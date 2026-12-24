/**
 * Login de verdade: Identity Platform (Firebase Auth), ou o emulador no desenvolvimento.
 * Carregado só quando o servidor pede login. Quem decide o acesso é sempre a API.
 */
import { initializeApp } from "firebase/app";
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  getMultiFactorResolver,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  TotpMultiFactorGenerator,
  type MultiFactorError,
  type MultiFactorResolver,
} from "firebase/auth";
import type { ConviteAberto, ModoAcesso, SessaoUsuario } from "@consultorio/shared";
import { api, ErroApi, usarToken } from "@/lib/api";
import { apagarAtividade, inativo, marcarAtividade } from "@/lib/inatividade";
import type { ProvedorAcesso, ResultadoEntrada } from "./provedorAcesso";

const MENSAGENS: Record<string, string> = {
  "auth/invalid-credential": "E-mail ou senha incorretos.",
  "auth/wrong-password": "E-mail ou senha incorretos.",
  "auth/user-not-found": "E-mail ou senha incorretos.",
  "auth/invalid-email": "E-mail inválido.",
  "auth/user-disabled": "Esta conta está desativada.",
  "auth/too-many-requests": "Muitas tentativas. Espere alguns minutos e tente de novo.",
  "auth/network-request-failed": "Sem conexão com o serviço de login. Confira a internet e tente de novo.",
  "auth/popup-closed-by-user": "A janela do Google foi fechada antes de terminar.",
  "auth/cancelled-popup-request": "A janela do Google foi fechada antes de terminar.",
  "auth/popup-blocked": "O navegador bloqueou a janela do Google. Libere os pop-ups deste site.",
  "auth/weak-password": "Escolha uma senha mais forte.",
  "auth/password-does-not-meet-requirements": "Escolha uma senha mais forte.",
  "auth/invalid-verification-code": "Código incorreto. Confira o app autenticador e tente de novo.",
  "auth/totp-challenge-timeout": "O tempo acabou. Entre de novo para receber outro pedido de código.",
};
const codigoDe = (e: unknown) => (e as { code?: string } | null)?.code ?? "";

/** Erro do Firebase com mensagem em português; os da API passam como estão. */
async function traduzir<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (!codigoDe(e).startsWith("auth/")) throw e;
    throw new Error(MENSAGENS[codigoDe(e)] ?? "Não foi possível concluir. Tente de novo.");
  }
}

export function provedorFirebase(cfg: Extract<ModoAcesso, { modo: "login" }>, aoPerderSessao: () => void): ProvedorAcesso {
  const auth = getAuth(initializeApp({ apiKey: cfg.chave, projectId: cfg.projeto, authDomain: cfg.dominio }));
  auth.languageCode = "pt-BR";
  if (cfg.emulador) connectAuthEmulator(auth, cfg.emulador, { disableWarnings: true });
  usarToken(async () => (await auth.currentUser?.getIdToken()) ?? null);

  let resolver: MultiFactorResolver | null = null;
  /** Convite à espera do código do autenticador. */
  let convitePendente: { token: string; nome?: string } | null = null;

  /** Sair em outra aba sai aqui também. */
  let dentro = false;
  onAuthStateChanged(auth, (u) => {
    if (!u && dentro) aoPerderSessao();
  });

  async function conferir(): Promise<ResultadoEntrada> {
    try {
      await api<SessaoUsuario>("GET", "/sessao");
      dentro = true;
      return { tipo: "entrou" };
    } catch (e) {
      if (e instanceof ErroApi && e.codigo === "sem_acesso") return { tipo: "sem_acesso", email: auth.currentUser?.email ?? "" };
      throw e;
    }
  }

  /** Aceita o convite que estiver pendente. Se a API recusar, a conta não fica aberta. */
  async function concluir(): Promise<ResultadoEntrada> {
    marcarAtividade();
    const convite = convitePendente;
    if (convite) {
      try {
        await api("POST", "/convites/aceitar", convite);
        convitePendente = null;
      } catch (e) {
        await signOut(auth);
        throw e;
      }
    }
    return conferir();
  }

  /** Faz o login; se a conta tem autenticador, guarda o pedido e devolve "codigo". */
  async function entrar(tentativa: () => Promise<unknown>): Promise<ResultadoEntrada> {
    resolver = null;
    try {
      await tentativa();
    } catch (e) {
      if (codigoDe(e) !== "auth/multi-factor-auth-required") return traduzir(Promise.reject(e));
      resolver = getMultiFactorResolver(auth, e as MultiFactorError);
      return { tipo: "codigo" };
    }
    return concluir();
  }

  const comGoogle = () => {
    const google = new GoogleAuthProvider();
    google.setCustomParameters({ prompt: "select_account" });
    return signInWithPopup(auth, google);
  };

  return {
    atual: async () => {
      await auth.authStateReady();
      if (!auth.currentUser) return null;
      if (inativo()) {
        await signOut(auth);
        return null;
      }
      try {
        const s = await api<SessaoUsuario>("GET", "/sessao");
        dentro = true;
        marcarAtividade();
        return s;
      } catch (e) {
        // Entrou na conta, mas ainda não no consultório: a tela de entrar resolve o próximo passo.
        if (e instanceof ErroApi && (e.status === 401 || e.codigo)) return null;
        throw e;
      }
    },
    entrarComGoogle: () => {
      convitePendente = null;
      return entrar(comGoogle);
    },
    entrarComSenha: (email, senha) => {
      convitePendente = null;
      return entrar(() => signInWithEmailAndPassword(auth, email, senha));
    },
    confirmarCodigo: async (codigo) => {
      if (!/^\d{6}$/.test(codigo)) throw new Error("O código tem 6 números.");
      const pedido = resolver;
      const fator = pedido?.hints.find((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
      if (!pedido || !fator) throw new Error("O pedido de código venceu. Volte e entre de novo.");
      await traduzir(pedido.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(fator.uid, codigo)));
      resolver = null;
      return concluir();
    },
    enviarRecuperacao: async (email) => {
      try {
        await sendPasswordResetEmail(auth, email);
      } catch (e) {
        // Não revela se a conta existe.
        if (codigoDe(e) !== "auth/user-not-found") return traduzir(Promise.reject(e));
      }
    },
    abrirConvite: (token) => api<ConviteAberto>("POST", "/convites/abrir", { token }),
    aceitarConvite: async (token, dados) => {
      if (dados === "google") {
        convitePendente = { token };
        return entrar(comGoogle);
      }
      const { email } = await api<ConviteAberto>("POST", "/convites/abrir", { token });
      convitePendente = { token, nome: dados.nome };
      return entrar(async () => {
        try {
          await createUserWithEmailAndPassword(auth, email, dados.senha);
        } catch (e) {
          if (codigoDe(e) !== "auth/email-already-in-use") throw e;
          // Já tem conta (ou o aceite falhou no meio): vale a senha dela.
          try {
            await signInWithEmailAndPassword(auth, email, dados.senha);
          } catch (e2) {
            if (codigoDe(e2) === "auth/multi-factor-auth-required") throw e2;
            throw new Error("Este e-mail já tem uma conta. Use a senha dela ou aceite com o Google.");
          }
        }
      });
    },
    metodos: () => {
      const u = auth.currentUser;
      const tem = (id: string) => !!u?.providerData.some((p) => p.providerId === id);
      return { google: tem("google.com"), senha: tem("password") };
    },
    sair: async () => {
      dentro = false;
      convitePendente = null;
      apagarAtividade();
      await signOut(auth);
    },
  };
}
