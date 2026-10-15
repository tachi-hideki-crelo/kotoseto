import { DurableObject } from "cloudflare:workers";
import type { Env } from "@taskroom/api/context";
import { syncCalendarUser } from "@taskroom/api/google-calendar";
import { idSchema } from "@taskroom/shared";

interface Connection {
  userId: string;
  sessionId: string;
  projectId: string | null;
}
function sendIfOpen(socket: WebSocket, message: object) {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.send(JSON.stringify(message));
  } catch (error) {
    // A peer can close between getWebSockets() and send(); other peers still need the signal.
    if (socket.readyState === WebSocket.OPEN)
      console.warn(
        JSON.stringify({
          event: "sync_delivery_failed",
          cause: error instanceof Error ? error.name : "UnknownError",
        }),
      );
  }
}
function closeIfOpen(socket: WebSocket, code: number, reason: string) {
  if (socket.readyState !== WebSocket.OPEN) return;
  try {
    socket.close(code, reason);
  } catch {
    // The peer closed after the readyState check.
  }
}
export class SyncRoom extends DurableObject<Env> {
  async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (
      new URL(request.url).origin === "https://sync.internal" &&
      path === "/calendar-sync" &&
      request.method === "POST"
    ) {
      const userId = idSchema.safeParse(request.headers.get("X-Calendar-User"));
      if (!userId.success) return new Response("Invalid user", { status: 400 });
      await syncCalendarUser(this.env, userId.data);
      return new Response("ok");
    }
    if (path === "/publish" && request.method === "POST") {
      for (const socket of this.ctx.getWebSockets()) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        const connection = socket.deserializeAttachment() as Connection;
        const validSession =
          (this.env.APP_ENV === "development" &&
            connection.sessionId === "local") ||
          (await this.env.DB.prepare(
            "SELECT 1 FROM session WHERE id=? AND user_id=? AND expires_at>? AND email_confirmed=1",
          )
            .bind(connection.sessionId, connection.userId, Date.now())
            .first());
        const validMember =
          !connection.projectId ||
          (await this.env.DB.prepare(
            "SELECT 1 FROM project_members WHERE project_id=? AND user_id=?",
          )
            .bind(connection.projectId, connection.userId)
            .first());
        if (!validSession || !validMember) {
          sendIfOpen(socket, { type: "access-revoked" });
          closeIfOpen(socket, 1008, "Access revoked");
          continue;
        }
        sendIfOpen(socket, {
          type: "changed",
          projectId: connection.projectId,
        });
      }
      return new Response("ok");
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("Not found", { status: 404 });
    const userId = request.headers.get("X-User-Id"),
      sessionId = request.headers.get("X-Session-Id");
    if (!userId || !sessionId)
      return new Response("Unauthorized", { status: 401 });
    const connections = this.ctx
      .getWebSockets()
      .filter(
        (ws) =>
          ws.readyState === WebSocket.OPEN &&
          (ws.deserializeAttachment() as Connection).userId === userId,
      );
    if (connections.length >= 12)
      return new Response("Too many connections", { status: 429 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({
      userId,
      sessionId,
      projectId: request.headers.get("X-Project-Id"),
    } satisfies Connection);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (message !== "ping") closeIfOpen(socket, 1008, "Read-only channel");
  }
  webSocketClose(socket: WebSocket) {
    // Incoming close events can report reserved codes such as 1005; never send them back.
    closeIfOpen(socket, 1000, "Closed");
  }
  webSocketError(socket: WebSocket) {
    closeIfOpen(socket, 1011, "Connection error");
  }
}
