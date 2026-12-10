import { test } from "node:test";
import assert from "node:assert/strict";
import { exigeJust, itensSemJust, resolveZ, headMissing } from "../lib/sc.ts";

const z = (c: string, f: string, i: number) => ({ i, c, f, cnpj: "", desc: "", end: "", pj: "", cc: "", obs: "", cep: "" });
const ZZF = [z("001", "01001", 0), z("002", "01002", 1), z("001", "01003", 2)];
const zzfByCode = new Map<string, typeof ZZF>();
for (const x of ZZF) zzfByCode.set(x.c, [...(zzfByCode.get(x.c) || []), x]);
const model = { ZZF, zzfByCode, fornBy: new Map() } as never;

test("justificativa exigida: demanda emergencial ou modalidade direta", () => {
  assert.equal(exigeJust({ dem: "Emergencial", mod: "Concorrencial" }), true);
  assert.equal(exigeJust({ dem: "Normal", mod: "Direta" }), true);
  assert.equal(exigeJust({ dem: "Normal", mod: "Concorrencial" }), false);
  const cart = (dem: string, just: string) => ({ head: { dem, mod: "Concorrencial" }, items: [{ c: "P1", just }] }) as never;
  assert.equal(itensSemJust(cart("Emergencial", "curta")).length, 1);
  assert.equal(itensSemJust(cart("Emergencial", "parada não programada")).length, 0);
  assert.equal(itensSemJust(cart("Normal", "")).length, 0);
});

test("local de entrega: só os da filial informada", () => {
  assert.equal(resolveZ(model, "001", "01003")?.f, "01003");
  assert.equal(resolveZ(model, "002", "01001"), null); // pertence à 01002
  assert.equal(resolveZ(model, "002", "09999")?.f, "01002"); // filial sem locais na ZZF: não trava
});

test("campos faltantes aparecem sem o código técnico", () => {
  const miss = headMissing(model, { head: {}, items: [], f: "01001" } as never, "01001");
  assert.ok(miss.length > 0 && miss.every(([, l]) => !/\(/.test(l.replace("(modalidade Direta)", ""))));
});
