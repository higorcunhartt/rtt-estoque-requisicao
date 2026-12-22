import { gunzipSync } from "node:zlib";
import type { Dataset } from "./types";
import { assemble, consultasToSpec, CONSULTAS, linhasDaConsulta, nomesDeFiliais, NOMES_CONSULTAS, validateSpec, type NomeConsulta, type SpecDados } from "./etl";
import type { Cel } from "./etl/xlsx-lite";
import { readStatus, writeDatasetText, writeStatus, type StatusFull } from "./store";

/** Aceita o formato interno (Dataset) ou o formato normalizado do consultor (SpecDados). */
export function normalizeSource(json: unknown): Dataset {
  const o = json as Record<string, unknown>;
  if (o && Array.isArray(o.rows) && Array.isArray(o.alm) && Array.isArray(o.prod)) {
    return o as unknown as Dataset;
  }
  const v = validateSpec(json);
  if (!v.ok) throw new Error("Dados inválidos: " + v.erros.slice(0, 5).join(" | "));
  return assemble(json as SpecDados);
}

/** Interpreta bytes recebidos (JSON puro ou gzip). */
export function parseBody(buf: Buffer): unknown {
  const raw = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
  return JSON.parse(raw.toString("utf8"));
}

export async function saveDataset(ds: Dataset, origem: StatusFull["origem"], detalhe?: string): Promise<StatusFull> {
  if (!ds.meta) throw new Error("Dados sem o bloco 'meta'.");
  ds.meta.geradoEm = new Date().toISOString();
  await writeDatasetText(JSON.stringify(ds));
  const st: StatusFull = { atualizadoEm: new Date().toISOString(), origem, detalhe, linhas: ds.rows.length };
  await writeStatus(st);
  return st;
}

/** Fonte preferida: as 8 consultas do n8n (SOURCE_BASE_URL). Alternativa antiga: um único JSON pronto (SOURCE_URL). */
export const consultasConfiguradas = () => !!process.env.SOURCE_BASE_URL;
export const sourceConfigured = () => consultasConfiguradas() || !!process.env.SOURCE_URL;

/** Uma atualização que passe disto sem terminar é considerada travada (a função em segundo plano vive até 15 min). */
const TRAVADA_APOS_MS = 20 * 60 * 1000;

/**
 * Marca "atualização em andamento" para que cliques repetidos ou o agendador não rodem duas ao mesmo tempo.
 * Devolve false se já houver uma em curso.
 */
export async function reservar(): Promise<boolean> {
  const prev = await readStatus();
  const desde = prev.iniciadoEm ? Date.parse(prev.iniciadoEm) : 0;
  if (prev.emAndamento && desde && Date.now() - desde < TRAVADA_APOS_MS) return false;
  await writeStatus({ ...prev, emAndamento: true, iniciadoEm: new Date().toISOString(), etapa: "Iniciando…", erro: undefined });
  return true;
}

/** Data de hoje no Brasil (AAAA-MM-DD): é a data-base da janela de 22 meses. */
const hojeBrasil = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(new Date());

const cabecalhos = (): Record<string, string> => {
  const h: Record<string, string> = { accept: "application/json" };
  if (process.env.SOURCE_TOKEN) h.authorization = `Bearer ${process.env.SOURCE_TOKEN}`;
  return h;
};

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Busca uma consulta; tenta de novo uma vez se a rede ou o servidor falharem. */
async function buscarConsulta(nome: NomeConsulta): Promise<unknown> {
  const url = `${process.env.SOURCE_BASE_URL!.replace(/\/+$/, "")}/${CONSULTAS[nome].caminho ?? nome}`;
  let ultimo = "";
  for (let tentativa = 1; tentativa <= 2; tentativa++) {
    try {
      const res = await fetch(url, { method: "GET", headers: cabecalhos(), cache: "no-store", signal: AbortSignal.timeout(240_000) });
      if (res.status >= 500 && tentativa === 1) { ultimo = `HTTP ${res.status}`; await espera(3000); continue; }
      if (!res.ok) throw new Error(`Consulta ${nome}: o servidor respondeu HTTP ${res.status}.`);
      const texto = await res.text();
      try {
        return JSON.parse(texto);
      } catch {
        throw new Error(`Consulta ${nome}: a resposta não é um JSON válido (${texto.slice(0, 80).replace(/\s+/g, " ")}).`);
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("Consulta ")) throw e;
      ultimo = e instanceof Error ? e.message : String(e);
      if (tentativa === 1) { await espera(3000); continue; }
    }
  }
  throw new Error(`Consulta ${nome}: não consegui acessar (${ultimo}).`);
}

/**
 * Busca as 8 consultas, uma de cada vez (a memória da função é limitada: cada JSON é convertido e descartado antes do próximo)
 * e monta o dataset.
 */
export async function montarDasConsultas(etapa: (msg: string) => Promise<void>): Promise<{ ds: Dataset; detalhe: string }> {
  const linhas = {} as Record<NomeConsulta, Cel[][]>;
  const contagem: string[] = [];
  let filiais: Record<string, string> = {};
  let i = 0;
  for (const nome of NOMES_CONSULTAS) {
    i++;
    await etapa(`Buscando a consulta ${nome} (${i} de ${NOMES_CONSULTAS.length})…`);
    const json = await buscarConsulta(nome);
    if (nome === "sb2") filiais = nomesDeFiliais(json);
    linhas[nome] = linhasDaConsulta(nome, json);
    contagem.push(`${nome} ${linhas[nome].length}`);
  }
  await etapa("Calculando consumo, lead time e necessidades…");
  const ds = normalizeSource(consultasToSpec(linhas, { base: hojeBrasil(), filiais }));
  if (ds.rows.length < 100) throw new Error(`O resultado ficou com só ${ds.rows.length} linhas de estoque. Por segurança, não atualizei os dados.`);
  return { ds, detalhe: `n8n: ${contagem.join(", ")} linhas` };
}

/** Busca os dados na fonte configurada e grava. Em caso de falha, os dados anteriores continuam valendo. */
export async function refreshFromSource(origem: "sistema" | "agendado"): Promise<StatusFull> {
  if (!sourceConfigured()) throw new Error("Fonte do sistema não configurada (variável SOURCE_BASE_URL).");
  const prev = await readStatus();
  const inicio = new Date().toISOString();
  const etapa = async (msg: string) => {
    try { await writeStatus({ ...prev, emAndamento: true, iniciadoEm: inicio, etapa: msg, erro: undefined }); } catch { /* só informativo */ }
  };
  await etapa("Iniciando…");
  try {
    let ds: Dataset;
    let detalhe: string;
    if (consultasConfiguradas()) {
      ({ ds, detalhe } = await montarDasConsultas(etapa));
    } else {
      const url = process.env.SOURCE_URL!;
      const method = process.env.SOURCE_METHOD || "GET";
      await etapa("Buscando os dados…");
      const res = await fetch(url, { method, headers: cabecalhos(), cache: "no-store" });
      if (!res.ok) throw new Error(`A fonte respondeu HTTP ${res.status}.`);
      ds = normalizeSource(parseBody(Buffer.from(await res.arrayBuffer())));
      detalhe = new URL(url).host;
    }
    await etapa("Gravando…");
    return await saveDataset(ds, origem, detalhe);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await writeStatus({ ...prev, emAndamento: false, iniciadoEm: undefined, etapa: undefined, erro: msg });
    throw e;
  }
}
