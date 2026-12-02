import { handle, json } from "@/lib/server/http";
import { requireWriter } from "@/lib/server/session";
import { internalToken } from "@/lib/auth";
import { refreshFromSource, reservar, sourceConfigured } from "@/lib/refresh";
import { readStatus, writeStatus } from "@/lib/store";

export const maxDuration = 60;

const naNetlify = () => !!(process.env.NETLIFY || process.env.NETLIFY_BLOBS_CONTEXT || process.env.DEPLOY_ID);

/** Botão "Atualizar agora": busca as consultas do Protheus (n8n). Só administrador/gestor logado ou token de máquina. */
export const POST = handle(async (req: Request) => {
  await requireWriter(req);
  if (!sourceConfigured()) {
    return json({ erro: "A fonte de dados do sistema ainda não foi configurada (SOURCE_BASE_URL). Use a atualização por Excel enquanto isso." }, 409);
  }
  if (!(await reservar())) {
    return json({ erro: "Já existe uma atualização em andamento. Aguarde terminar." }, 409);
  }

  // Na Netlify o trabalho roda em função em segundo plano (até 15 min); o painel acompanha pelo /api/status.
  if (naNetlify() && internalToken()) {
    const origem = process.env.URL || new URL(req.url).origin;
    try {
      const r = await fetch(`${origem}/.netlify/functions/atualizar-background`, {
        method: "POST",
        headers: { authorization: `Bearer ${internalToken()}`, "x-origem": "sistema", "x-reservado": "1" },
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return json({ emAndamento: true }, 202);
    } catch (e) {
      const prev = await readStatus();
      const erro = `Não consegui iniciar a atualização no servidor (${e instanceof Error ? e.message : "falha"}).`;
      await writeStatus({ ...prev, emAndamento: false, iniciadoEm: undefined, etapa: undefined, erro });
      return json({ erro }, 502);
    }
  }

  // Fora da Netlify (desenvolvimento local): roda na própria requisição.
  try {
    return json(await refreshFromSource("sistema"));
  } catch (e) {
    return json({ erro: e instanceof Error ? e.message : "Falha ao atualizar." }, 502);
  }
});
