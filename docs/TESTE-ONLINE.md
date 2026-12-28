# Versão de teste online

Para até 5 pessoas testarem pela internet, **só com dados fictícios**. O porquê e os custos estão em `docs/PLANO.md` (Fase 6.3b). Os comandos ainda não foram rodados contra a nuvem.

## Uma vez

1. **Banco.** Já criado no Neon em 28 dez 2026: projeto `consultorio-teste`, plano grátis, São Paulo, Postgres 17, tamanho fixo de 0,25 CU. No painel, em Connect, escolha o banco `consultorio`, desligue "Connection pooling" e copie o endereço da **conexão direta** (sem `-pooler`). Ele tem a senha: não cole em chat, arquivo ou commit.
2. **Google Cloud.** `gcloud auth login` e depois `scripts/teste-online.sh preparar`. Ele pede o endereço do banco e o guarda no Secret Manager.
3. **Login.** No Firebase, projeto `consultorio-stg`, Authentication: ligue "E-mail/senha" e "Google". Em Configurações do projeto, crie um app da Web e copie a `apiKey` (é pública).
4. **Orçamento.** Em Faturamento, um alerta de US$ 1 para o `consultorio-stg`. Ele avisa, não bloqueia.

## Publicar

```sh
FIREBASE_CHAVE=<apiKey> scripts/teste-online.sh publicar
```

Na primeira vez, autorize o endereço que aparecer no fim em Authentication > Configurações > Domínios autorizados.

## Convidar

```sh
scripts/teste-online.sh convidar pessoa@exemplo.com
```

Precisa do Docker aberto. Cada pessoa ganha um consultório próprio, já com pacientes fictícios. O link vale 7 dias e uma vez; se ela perder, rode de novo: o consultório é o mesmo.

## Antes de convidar alguém

- [ ] Entrar com uma conta sua por e-mail e senha, e outra com o Google
- [ ] Marcar sessão, pagamento e nota; baixar o PDF
- [ ] Convidar um segundo e-mail seu e conferir que um consultório não vê o outro
- [ ] A faixa "Ambiente de teste" aparece no computador e no celular
- [ ] Depois de 10 minutos sem uso, o banco aparece dormindo no painel do Neon

## Desligar

`scripts/teste-online.sh desligar` tira o app do ar. O banco se apaga no painel do Neon.
