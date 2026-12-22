/**
 * Consultas do n8n (JSON) -> tabelas do ETL.
 *
 * Cada consulta devolve uma lista de objetos com os mesmos nomes de coluna das planilhas. Aqui conferimos as colunas,
 * convertemos datas e entregamos linhas (arrays) na ordem de COLUNAS, que é o que o ETL comum espera.
 */
import type { Cel } from "./xlsx-lite";
import { COLUNAS, tabelasToSpec, type OpcoesExcel, type Tabelas } from "./excel";
import type { SpecDados } from "./spec";

export type NomeConsulta = "zzf" | "sbm" | "sb1" | "sb2" | "nnr" | "sc1" | "sc7" | "sd1";
type TipoData = "serial" | "ymd";

interface Def {
  tabela: keyof Tabelas;
  /** Abaixo disto a consulta é considerada falha (evita publicar dados vazios por engano). */
  minimo: number;
  /** Endereço no n8n, quando difere do nome (o n8n diferencia maiúsculas de minúsculas). */
  caminho?: string;
  /** Colunas de data e como o ETL as lê: número serial do Excel ("serial") ou texto AAAAMMDD ("ymd"). */
  datas?: Record<string, TipoData>;
}

/** Ordem de busca: as menores primeiro. */
export const CONSULTAS: Record<NomeConsulta, Def> = {
  sbm: { tabela: "grp", minimo: 1 },
  zzf: { tabela: "zzf", minimo: 1 },
  nnr: { tabela: "nnr", minimo: 100, caminho: "NNR" },
  sb2: { tabela: "cus", minimo: 100 },
  sb1: { tabela: "cad", minimo: 100 },
  sd1: { tabela: "mapa", minimo: 100, datas: { "DT EMISSAO PC": "serial", NF_DT_DIGITACAO: "ymd" } },
  sc1: { tabela: "sc", minimo: 100, datas: { C1_EMISSAO: "serial", C1_DATPRF: "serial" } },
  sc7: { tabela: "ped", minimo: 100, datas: { dt_emissao: "serial", dt_entrega: "serial" } },
};
export const NOMES_CONSULTAS = Object.keys(CONSULTAS) as NomeConsulta[];

/** "2025-06-04T00:00:00.000Z" -> componentes da data (sem passar por fuso). Datas antes de 1990 são "vazio" do Protheus. */
function dataIso(v: string): { y: number; m: number; d: number } | null {
  const k = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (!k) return null;
  const y = +k[1], m = +k[2], d = +k[3];
  return y >= 1990 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? { y, m, d } : null;
}

function celula(v: unknown, tipo?: TipoData): Cel {
  if (v == null) return null;
  if (typeof v === "number") return tipo === "ymd" ? null : v;
  if (typeof v !== "string") return String(v);
  const t = v.replace(/\0/g, "");
  if (!tipo) return t;
  const dt = dataIso(t);
  if (tipo === "ymd") return dt ? `${dt.y}${String(dt.m).padStart(2, "0")}${String(dt.d).padStart(2, "0")}` : null;
  return dt ? Date.UTC(dt.y, dt.m - 1, dt.d) / 864e5 + 25569 : null; // serial do Excel
}

/** Confere o formato da resposta e converte para linhas na ordem de COLUNAS. */
export function linhasDaConsulta(nome: NomeConsulta, json: unknown): Cel[][] {
  const def = CONSULTAS[nome];
  if (!Array.isArray(json)) {
    const dica = json && typeof json === "object" ? ` Resposta: ${JSON.stringify(json).slice(0, 160)}` : "";
    throw new Error(`Consulta ${nome}: a resposta não é uma lista JSON.${dica}`);
  }
  const cols = COLUNAS[def.tabela] as readonly string[];
  // Colunas presentes em qualquer uma das primeiras linhas (o n8n inclui chaves com valor nulo).
  const presentes = new Set<string>();
  for (let i = 0; i < Math.min(json.length, 200); i++) {
    const o = json[i];
    if (o && typeof o === "object") for (const k of Object.keys(o)) presentes.add(k);
  }
  const faltam = cols.filter((c) => !presentes.has(c));
  if (json.length > 0 && faltam.length) throw new Error(`Consulta ${nome}: faltam as colunas ${faltam.join(", ")}.`);
  if (json.length < def.minimo) {
    throw new Error(`Consulta ${nome}: veio com ${json.length} linha(s), esperado pelo menos ${def.minimo}. Por segurança, não atualizei os dados.`);
  }
  const datas = def.datas ?? {};
  const tipos = cols.map((c) => datas[c]);
  return json.map((o) => {
    const r = o as Record<string, unknown>;
    return cols.map((c, i) => celula(r[c], tipos[i]));
  });
}

/** A sb2 traz também NOME_FILIAL. É opcional: sem ela a tela mostra só o código. */
export function nomesDeFiliais(json: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(json)) return out;
  for (const o of json as Record<string, unknown>[]) {
    const f = String(o?.B2_FILIAL ?? "").trim();
    const nome = String(o?.NOME_FILIAL ?? "").replace(/\0/g, "").replace(/\s+/g, " ").trim();
    if (f && nome) out[f] = nome;
  }
  return out;
}

/** Monta o SpecDados a partir das linhas já convertidas de cada consulta. */
export function consultasToSpec(linhas: Record<NomeConsulta, Cel[][]>, opts: OpcoesExcel = {}): SpecDados {
  const t = {} as Tabelas;
  for (const n of NOMES_CONSULTAS) t[CONSULTAS[n].tabela] = linhas[n];
  return tabelasToSpec(t, opts);
}
