/**
 * Cabeçalhos de segurança do app servido pela API. O navegador só carrega o que é do próprio
 * app e, com login, o que o Firebase usa para entrar (inclusive a janela do Google).
 */
import type { MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { ConfigLogin } from "./config";

export function cabecalhosSeguros(login: ConfigLogin | null): MiddlewareHandler {
  const naNuvem = !!login && !login.emulador;
  const google = login ? ["https://apis.google.com"] : [];
  const telaLogin = login ? [login.emulador ? `http://${login.emulador}` : `https://${login.dominio}`] : [];
  const apis = login ? (login.emulador ? [`http://${login.emulador}`] : ["https://identitytoolkit.googleapis.com", "https://securetoken.googleapis.com"]) : [];
  return secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...google],
      // Os componentes posicionam menus e a agenda com style="…".
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: ["'self'", ...apis],
      frameSrc: login ? telaLogin : ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
    // "allow-popups": a janela de login do Google precisa responder à página.
    crossOriginOpenerPolicy: "same-origin-allow-popups",
    referrerPolicy: "strict-origin-when-cross-origin",
    strictTransportSecurity: naNuvem ? "max-age=31536000" : false,
    xFrameOptions: "DENY",
  });
}
