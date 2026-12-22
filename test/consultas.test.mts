import { test } from "node:test";
import assert from "node:assert/strict";
import { CONSULTAS, COLUNAS, consultasToSpec, linhasDaConsulta, nomesDeFiliais, type NomeConsulta } from "../lib/etl/index.ts";
import { internalToken, authorizedInternal } from "../lib/auth.ts";

type Obj = Record<string, unknown>;
const ISO = (d: string) => `${d}T00:00:00.000Z`;

/** Linha de uma consulta: todas as colunas esperadas, com `v` por cima. */
const linha = (nome: NomeConsulta, v: Obj): Obj => {
  const o: Obj = {};
  for (const c of COLUNAS[CONSULTAS[nome].tabela]) o[c] = "";
  return { ...o, ...v };
};
/** Completa até o mínimo exigido, com linhas de enchimento que não interferem no cálculo. */
const enchida = (nome: NomeConsulta, reais: Obj[], gera: (i: number) => Obj): Obj[] => {
  const out = [...reais];
  for (let i = 0; out.length < CONSULTAS[nome].minimo; i++) out.push(linha(nome, gera(i)));
  return out;
};

function cenario() {
  const sbm = [linha("sbm", { BM_GRUPO: "G1", BM_DESC: "Grupo", BM_XMVEST: "S" })];
  const zzf = [linha("zzf", { ZZF_REF: "001", ZZF_FILRES: "01001", ZZF_LOCENT: "Local\t1  ", ZZF_DESCLE: "Rua A\u0000" })];
  const sb1 = enchida("sb1", [linha("sb1", { B1_COD: "P1   ", B1_DESC: "Produto 1", B1_TIPO: "ME", B1_UM: "UN", B1_GRUPO: "G1", B1_MSBLQL: "2", BM_XMVEST: "S" })],
    (i) => ({ B1_COD: `F${i}`, B1_DESC: "x", B1_TIPO: "ME", B1_UM: "UN", B1_GRUPO: "G1", B1_MSBLQL: "2", BM_XMVEST: "S" }));
  const sb2 = enchida("sb2", [linha("sb2", { B2_FILIAL: "01001", B2_LOCAL: "0101", ARMAZEM: "Armazem 1", B2_COD: "P1", B2_QATU: 5, B2_VATU1: 50, B2_CM1: 10 })],
    (i) => ({ B2_FILIAL: "01001", B2_LOCAL: "0101", ARMAZEM: "Armazem 1", B2_COD: `F${i}`, B2_QATU: 1, B2_VATU1: 1, B2_CM1: 1 }));
  const nnr = enchida("nnr", [linha("nnr", { NNR_FILIAL: "01001", NNR_CODIGO: "0197", NNR_DESCRI: "ARM DE BRINDES   " }), linha("nnr", { NNR_FILIAL: "01001", NNR_CODIGO: "0101", NNR_DESCRI: "Armazem 1" })],
    (i) => ({ NNR_FILIAL: "09999", NNR_CODIGO: `${i}`, NNR_DESCRI: "x" }));
  const sc1 = enchida("sc1", [], (i) => ({ C1_FILIAL: "01001", C1_NUM: String(i), C1_EMISSAO: ISO("2026-05-01"), C1_ITEM: "0001", C1_PRODUTO: "F1", C1_APROV: "L", QTD_PENDENTE_RESIDUADA: 0 }));
  // PC de 10 unidades, todas entregues: NF de 6 em março/2026; as outras 4 caem na data de entrega prevista (abril/2026).
  const sc7 = enchida("sc7", [linha("sc7", {
    filial: "01001", dt_emissao: ISO("2026-02-01"), numero_pc: "000001", item: "0001", produto: "P1", quantidade: 10, qtd_entregue: 10,
    dt_entrega: ISO("2026-04-05"), armazem: "0101", fil_fat_ent: "01001", controle_ap: "L", cod_fornece: "F1", loja: "01",
  })], (i) => ({ filial: "01001", dt_emissao: ISO("2026-05-01"), numero_pc: `9${i}`, item: "0001", produto: "F1", quantidade: 1, qtd_entregue: 0, armazem: "0101", fil_fat_ent: "01001", controle_ap: "L" }));
  const sd1 = enchida("sd1", [linha("sd1", {
    FILIAL_ENTREGA: "01001", "PC NUM": "000001", ITEM_NUM_NO_PEDIDO: "0001", ITEM_COD_PRD: "P1", "DT EMISSAO PC": ISO("2026-02-01"),
    NF: "123 ", NF_DT_DIGITACAO: ISO("2026-03-10"), NF_ITM_QTD: 6,
  })], (i) => ({ FILIAL_ENTREGA: "01001", "PC NUM": `8${i}`, ITEM_NUM_NO_PEDIDO: "0001", ITEM_COD_PRD: "F1", "DT EMISSAO PC": ISO("2026-05-01"), NF: `N${i}`, NF_DT_DIGITACAO: ISO("2026-05-02"), NF_ITM_QTD: 1 }));
  return { sbm, zzf, sb1, sb2, nnr, sc1, sc7, sd1 } as Record<NomeConsulta, Obj[]>;
}

test("converte datas, limpa texto e respeita a ordem das colunas", () => {
  const c = cenario();
  const sd1 = linhasDaConsulta("sd1", c.sd1);
  assert.deepEqual(COLUNAS.mapa.length, sd1[0].length);
  assert.equal(sd1[0][0], "01001");
  assert.equal(sd1[0][4], Date.UTC(2026, 1, 1) / 864e5 + 25569); // data de emissão como serial do Excel
  assert.equal(sd1[0][6], "20260310"); // digitação da NF como AAAAMMDD
  const zzf = linhasDaConsulta("zzf", c.zzf);
  assert.equal(zzf[0][4], "Rua A"); // \u0000 removido
  // "data vazia" do Protheus (1900) vira nulo
  const sc7 = linhasDaConsulta("sc7", [linha("sc7", { dt_entrega: "1900-01-01T00:00:00.000Z" }), ...c.sc7]);
  assert.equal(sc7[0][10], null);
});

test("recusa respostas incompletas: coluna ausente, lista curta e não-lista", () => {
  const c = cenario();
  const semCol = c.sc7.map((o) => { const { qtd_entregue: _q, ...r } = o; return r; });
  assert.throws(() => linhasDaConsulta("sc7", semCol), /sc7.*faltam as colunas qtd_entregue/);
  assert.throws(() => linhasDaConsulta("sb2", c.sb2.slice(0, 5)), /sb2.*veio com 5 linha/);
  assert.throws(() => linhasDaConsulta("sb1", { message: "Workflow error" }), /sb1.*não é uma lista JSON/);
  assert.throws(() => linhasDaConsulta("zzf", []), /zzf.*veio com 0 linha/);
});

test("consumo: NF no mês da digitação e o restante na entrega prevista", () => {
  const c = cenario();
  const linhas = {} as Record<NomeConsulta, ReturnType<typeof linhasDaConsulta>>;
  for (const n of Object.keys(c) as NomeConsulta[]) linhas[n] = linhasDaConsulta(n, c[n]);
  const spec = consultasToSpec(linhas, { base: "2026-12-01" });
  const mine = spec.consumo_mensal.filter((x) => x.produto === "P1" && x.filial === "01001" && x.local === "0101");
  assert.deepEqual(mine.map((x) => [x.mes, x.qtd]).sort(), [["2026-03", 6], ["2026-04", 4]]);
  assert.equal(spec.meta.meses[0], "2025-02");
  assert.equal(spec.meta.meses.at(-1), "2026-11");
  assert.equal(spec.locais_entrega[0].descricao, "Rua A");
  assert.equal(spec.locais_entrega[0].local, "Local 1");
});

test("só entra armazém cadastrado na filial, com o nome do cadastro", () => {
  const c = cenario();
  const po = (filial: string) => linha("sc7", { filial, fil_fat_ent: filial, dt_emissao: ISO("2026-05-01"), dt_entrega: ISO("2026-05-05"), numero_pc: `8${filial}`, item: "0001", produto: "P1", quantidade: 1, qtd_entregue: 1, armazem: "0197", controle_ap: "L" });
  c.sc7.push(po("01001"), po("03001"));
  const linhas = {} as Record<NomeConsulta, ReturnType<typeof linhasDaConsulta>>;
  for (const n of Object.keys(c) as NomeConsulta[]) linhas[n] = linhasDaConsulta(n, c[n]);
  const arm = consultasToSpec(linhas, { base: "2026-12-01" }).armazens;
  const nome = (f: string, l: string) => arm.find((a) => a.filial === f && a.local === l)?.nome;
  assert.equal(nome("01001", "0197"), "ARM DE BRINDES");
  assert.equal(nome("03001", "0197"), undefined); // sem cadastro nessa filial: não entra
  assert.equal(nome("01001", "0101"), "Armazem 1");
  assert.equal(arm.some((a) => a.filial === "09999"), false); // o cadastro só dá nome, não cria armazém
});

test("nome da filial vem da sb2 e chega ao spec", () => {
  const nomes = nomesDeFiliais([{ B2_FILIAL: "01001 ", NOME_FILIAL: "RTT-MATRIZ   " }, { B2_FILIAL: "01002" }]);
  assert.deepEqual(nomes, { "01001": "RTT-MATRIZ" });
  const c = cenario();
  const linhas = {} as Record<NomeConsulta, ReturnType<typeof linhasDaConsulta>>;
  for (const n of Object.keys(c) as NomeConsulta[]) linhas[n] = linhasDaConsulta(n, c[n]);
  assert.deepEqual(consultasToSpec(linhas, { base: "2026-12-01", filiais: nomes }).filiais, nomes);
});

test("token interno: derivado do JWT_SECRET e aceito só quando confere", () => {
  process.env.JWT_SECRET = "x".repeat(40);
  process.env.ADMIN_TOKEN = "admin-de-teste";
  const t = internalToken();
  assert.match(t, /^[0-9a-f]{64}$/);
  const req = (tok: string) => new Request("http://x/", { method: "POST", headers: { authorization: `Bearer ${tok}` } });
  assert.equal(authorizedInternal(req(t)), true);
  assert.equal(authorizedInternal(req("errado")), false);
  assert.equal(authorizedInternal(new Request("http://x/", { method: "POST" })), false);
});
