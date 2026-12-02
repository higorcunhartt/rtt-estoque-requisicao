// Agendador: dispara a atualização 2x por dia, logo depois que o espelho do banco atualiza.
// O cron da Netlify é em UTC; Brasília = UTC-3 (sem horário de verão): 11:00 e 16:00 UTC = 08:00 e 13:00 em Brasília.
import type { Config } from "@netlify/functions";
import { internalToken } from "../../lib/auth";

export default async () => {
  const base = process.env.URL;
  if (!base || !internalToken() || !(process.env.SOURCE_BASE_URL || process.env.SOURCE_URL)) {
    console.log("Agenda ignorada: defina SOURCE_BASE_URL e JWT_SECRET (a URL do site vem da Netlify).");
    return;
  }
  const r = await fetch(`${base}/.netlify/functions/atualizar-background`, {
    method: "POST",
    headers: { authorization: `Bearer ${internalToken()}`, "x-origem": "agendado" },
  });
  console.log("Atualização agendada disparada:", r.status);
};

export const config: Config = { schedule: "0 11,16 * * *" };
