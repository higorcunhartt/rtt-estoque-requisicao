// Função em segundo plano (sufixo -background): até 15 min de execução.
// Busca as consultas do Protheus (n8n), calcula e grava no Netlify Blobs. Em caso de falha, os dados anteriores continuam valendo.
import { authorizedInternal } from "../../lib/auth";
import { refreshFromSource, reservar } from "../../lib/refresh";

export default async (req: Request) => {
  if (!authorizedInternal(req)) return new Response("Não autorizado", { status: 401 });
  // O botão já reservou a vez ("x-reservado"); o agendador não, então reserva aqui e desiste se já houver outra rodando.
  if (req.headers.get("x-reservado") !== "1" && !(await reservar())) {
    console.log("Atualização ignorada: já existe uma em andamento.");
    return;
  }
  try {
    await refreshFromSource(req.headers.get("x-origem") === "sistema" ? "sistema" : "agendado");
  } catch (e) {
    console.error("Falha na atualização:", e);
  }
};
