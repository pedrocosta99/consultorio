-- Papel das requisições (não é dono das tabelas: o RLS vale para ele). Papéis são do
-- servidor, não do banco: pode já existir.
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'consultorio_app') THEN
		CREATE ROLE consultorio_app NOLOGIN;
	END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	-- Quem conecta precisa poder virar o papel (SET ROLE).
	EXECUTE format('GRANT consultorio_app TO %I', current_user);
END $$;
--> statement-breakpoint
CREATE TABLE "acessos" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "acessos_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"consultorio_id" text NOT NULL,
	"usuario_id" text NOT NULL,
	"acao" text NOT NULL,
	"paciente_id" text,
	"em" timestamp(3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "acessos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "compromissos" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"tipo" text NOT NULL,
	"titulo" text NOT NULL,
	"categoria" text NOT NULL,
	"inicio" timestamp(3) with time zone NOT NULL,
	"duracao_min" integer NOT NULL,
	"fuso" text NOT NULL,
	"recorrencia" text,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "compromissos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "compromissos_excecoes" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"compromisso_id" text NOT NULL,
	"data" date NOT NULL,
	"cancelado" boolean DEFAULT false NOT NULL,
	"inicio" timestamp(3) with time zone,
	"duracao_min" integer,
	"titulo" text,
	CONSTRAINT "compromissos_excecoes_compromisso_id_data_pk" PRIMARY KEY("compromisso_id","data")
);
--> statement-breakpoint
ALTER TABLE "compromissos_excecoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "configuracoes" (
	"consultorio_id" text PRIMARY KEY NOT NULL,
	"moedas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mensagens" jsonb,
	"horario_atendimento" jsonb,
	"atualizado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "configuracoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "consultorios" (
	"id" text PRIMARY KEY NOT NULL,
	"nome" text NOT NULL,
	"fuso" text NOT NULL,
	"moeda_principal" text DEFAULT 'BRL' NOT NULL,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "consultorios" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "contas" (
	"ordem" integer GENERATED ALWAYS AS IDENTITY (sequence name "contas_ordem_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"nome" text NOT NULL,
	"instituicao" text NOT NULL,
	"pais" text NOT NULL,
	"moeda" text NOT NULL,
	"tipo" text NOT NULL,
	"ativa" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contas" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "contratos" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"paciente_id" text NOT NULL,
	"dias_semana" jsonb NOT NULL,
	"horario" text NOT NULL,
	"horarios_dia" jsonb,
	"duracao_min" integer NOT NULL,
	"valor_centavos" integer NOT NULL,
	"moeda" text NOT NULL,
	"cobranca" text NOT NULL,
	"politica_faltas" text DEFAULT '' NOT NULL,
	"vigente_de" date NOT NULL,
	"vigente_ate" date,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contratos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cotacoes" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"data" date NOT NULL,
	"moeda" text NOT NULL,
	"taxa" integer NOT NULL,
	"fonte" text NOT NULL,
	CONSTRAINT "cotacoes_consultorio_id_data_moeda_pk" PRIMARY KEY("consultorio_id","data","moeda")
);
--> statement-breakpoint
ALTER TABLE "cotacoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "eventos_agenda" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"integracao_id" text NOT NULL,
	"origem" text NOT NULL,
	"origem_id" text NOT NULL,
	"google_evento_id" text NOT NULL,
	"etag" text,
	"sincronizado_em" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "eventos_agenda_integracao_id_origem_origem_id_pk" PRIMARY KEY("integracao_id","origem","origem_id")
);
--> statement-breakpoint
ALTER TABLE "eventos_agenda" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "feriados" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"data" date NOT NULL,
	"descricao" text NOT NULL,
	CONSTRAINT "feriados_consultorio_id_data_pk" PRIMARY KEY("consultorio_id","data")
);
--> statement-breakpoint
ALTER TABLE "feriados" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "fila_saida" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "fila_saida_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"origem" text NOT NULL,
	"origem_id" text NOT NULL,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"processado_em" timestamp(3) with time zone,
	"tentativas" integer DEFAULT 0 NOT NULL,
	"erro" text
);
--> statement-breakpoint
ALTER TABLE "fila_saida" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "integracoes_google" (
	"id" text PRIMARY KEY NOT NULL,
	"consultorio_id" text NOT NULL,
	"usuario_id" text NOT NULL,
	"email_google" text NOT NULL,
	"calendario_id" text NOT NULL,
	"calendario_nome" text NOT NULL,
	"refresh_token_cifrado" text,
	"titulo_sessao" text DEFAULT 'iniciais' NOT NULL,
	"simulada" boolean DEFAULT true NOT NULL,
	"ultimo_sync_em" timestamp(3) with time zone,
	"erro" text,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "integracoes_google" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lancamentos" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"data" date NOT NULL,
	"tipo" text NOT NULL,
	"descricao" text NOT NULL,
	"valor_centavos" integer NOT NULL,
	"moeda" text NOT NULL,
	"categoria" text NOT NULL,
	"fixo" boolean DEFAULT false NOT NULL,
	"serie_id" text,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lancamentos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "membros" (
	"consultorio_id" text NOT NULL,
	"usuario_id" text NOT NULL,
	"papel" text NOT NULL,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membros_consultorio_id_usuario_id_pk" PRIMARY KEY("consultorio_id","usuario_id")
);
--> statement-breakpoint
ALTER TABLE "membros" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "meta_sistema" (
	"chave" text PRIMARY KEY NOT NULL,
	"valor" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notas" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"paciente_id" text NOT NULL,
	"sessao_id" text,
	"tipo" text NOT NULL,
	"texto" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"levar_supervisao" boolean DEFAULT false NOT NULL,
	"natureza" text NOT NULL,
	"supervisao_texto" text DEFAULT '' NOT NULL,
	"supervisao_em" date,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"criado_por" text,
	"atualizado_por" text
);
--> statement-breakpoint
ALTER TABLE "notas" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pacientes" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"nome" text NOT NULL,
	"apelido" text NOT NULL,
	"contato" text,
	"origem" text NOT NULL,
	"modalidade" text NOT NULL,
	"status" text NOT NULL,
	"inicio_em" date NOT NULL,
	"fuso" text NOT NULL,
	"pontos_fixos" text DEFAULT '' NOT NULL,
	"arquivado_em" timestamp(3) with time zone,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp(3) with time zone,
	"criado_por" text,
	"atualizado_por" text
);
--> statement-breakpoint
ALTER TABLE "pacientes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pagamento_sessoes" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"pagamento_id" text NOT NULL,
	"sessao_id" text NOT NULL,
	CONSTRAINT "pagamento_sessoes_pagamento_id_sessao_id_pk" PRIMARY KEY("pagamento_id","sessao_id")
);
--> statement-breakpoint
ALTER TABLE "pagamento_sessoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pagamentos" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"paciente_id" text NOT NULL,
	"valor_centavos" integer NOT NULL,
	"moeda" text NOT NULL,
	"data" date NOT NULL,
	"meio" text NOT NULL,
	"conta_id" text NOT NULL,
	"observacao" text DEFAULT '' NOT NULL,
	"recibo_em" date,
	"recibo_numero" text DEFAULT '' NOT NULL,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp(3) with time zone,
	"criado_por" text,
	"atualizado_por" text
);
--> statement-breakpoint
ALTER TABLE "pagamentos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sessoes" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"paciente_id" text NOT NULL,
	"contrato_id" text,
	"vaga" text,
	"inicio" timestamp(3) with time zone NOT NULL,
	"duracao_min" integer NOT NULL,
	"estado" text NOT NULL,
	"valor_centavos" integer NOT NULL,
	"moeda" text NOT NULL,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp(3) with time zone,
	"criado_por" text,
	"atualizado_por" text
);
--> statement-breakpoint
ALTER TABLE "sessoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "usuarios" (
	"id" text PRIMARY KEY NOT NULL,
	"uid_externo" text,
	"nome" text NOT NULL,
	"email" text NOT NULL,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usuarios" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "acessos" ADD CONSTRAINT "acessos_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compromissos" ADD CONSTRAINT "compromissos_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compromissos_excecoes" ADD CONSTRAINT "compromissos_excecoes_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compromissos_excecoes" ADD CONSTRAINT "compromissos_excecoes_compromisso_id_compromissos_id_fk" FOREIGN KEY ("compromisso_id") REFERENCES "public"."compromissos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "configuracoes" ADD CONSTRAINT "configuracoes_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas" ADD CONSTRAINT "contas_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contratos" ADD CONSTRAINT "contratos_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contratos" ADD CONSTRAINT "contratos_paciente_id_pacientes_id_fk" FOREIGN KEY ("paciente_id") REFERENCES "public"."pacientes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cotacoes" ADD CONSTRAINT "cotacoes_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos_agenda" ADD CONSTRAINT "eventos_agenda_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "eventos_agenda" ADD CONSTRAINT "eventos_agenda_integracao_id_integracoes_google_id_fk" FOREIGN KEY ("integracao_id") REFERENCES "public"."integracoes_google"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feriados" ADD CONSTRAINT "feriados_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fila_saida" ADD CONSTRAINT "fila_saida_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integracoes_google" ADD CONSTRAINT "integracoes_google_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lancamentos" ADD CONSTRAINT "lancamentos_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membros" ADD CONSTRAINT "membros_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membros" ADD CONSTRAINT "membros_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notas" ADD CONSTRAINT "notas_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notas" ADD CONSTRAINT "notas_paciente_id_pacientes_id_fk" FOREIGN KEY ("paciente_id") REFERENCES "public"."pacientes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notas" ADD CONSTRAINT "notas_sessao_id_sessoes_id_fk" FOREIGN KEY ("sessao_id") REFERENCES "public"."sessoes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pacientes" ADD CONSTRAINT "pacientes_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamento_sessoes" ADD CONSTRAINT "pagamento_sessoes_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamento_sessoes" ADD CONSTRAINT "pagamento_sessoes_pagamento_id_pagamentos_id_fk" FOREIGN KEY ("pagamento_id") REFERENCES "public"."pagamentos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamento_sessoes" ADD CONSTRAINT "pagamento_sessoes_sessao_id_sessoes_id_fk" FOREIGN KEY ("sessao_id") REFERENCES "public"."sessoes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_paciente_id_pacientes_id_fk" FOREIGN KEY ("paciente_id") REFERENCES "public"."pacientes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_conta_id_contas_id_fk" FOREIGN KEY ("conta_id") REFERENCES "public"."contas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessoes" ADD CONSTRAINT "sessoes_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessoes" ADD CONSTRAINT "sessoes_paciente_id_pacientes_id_fk" FOREIGN KEY ("paciente_id") REFERENCES "public"."pacientes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessoes" ADD CONSTRAINT "sessoes_contrato_id_contratos_id_fk" FOREIGN KEY ("contrato_id") REFERENCES "public"."contratos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "acessos_em" ON "acessos" USING btree ("consultorio_id","em");--> statement-breakpoint
CREATE INDEX "compromissos_inicio" ON "compromissos" USING btree ("consultorio_id","inicio");--> statement-breakpoint
CREATE INDEX "compromissos_excecoes_consultorio" ON "compromissos_excecoes" USING btree ("consultorio_id");--> statement-breakpoint
CREATE INDEX "contas_consultorio" ON "contas" USING btree ("consultorio_id");--> statement-breakpoint
CREATE INDEX "contratos_paciente" ON "contratos" USING btree ("paciente_id");--> statement-breakpoint
CREATE INDEX "contratos_consultorio" ON "contratos" USING btree ("consultorio_id");--> statement-breakpoint
CREATE INDEX "eventos_agenda_consultorio" ON "eventos_agenda" USING btree ("consultorio_id");--> statement-breakpoint
CREATE INDEX "fila_saida_pendentes" ON "fila_saida" USING btree ("consultorio_id","processado_em","id");--> statement-breakpoint
CREATE UNIQUE INDEX "integracoes_google_pessoa" ON "integracoes_google" USING btree ("consultorio_id","usuario_id");--> statement-breakpoint
CREATE INDEX "lancamentos_data" ON "lancamentos" USING btree ("consultorio_id","data");--> statement-breakpoint
CREATE INDEX "lancamentos_serie" ON "lancamentos" USING btree ("serie_id");--> statement-breakpoint
CREATE INDEX "notas_paciente" ON "notas" USING btree ("paciente_id");--> statement-breakpoint
CREATE INDEX "notas_sessao" ON "notas" USING btree ("sessao_id");--> statement-breakpoint
CREATE INDEX "notas_consultorio" ON "notas" USING btree ("consultorio_id");--> statement-breakpoint
CREATE INDEX "pacientes_status" ON "pacientes" USING btree ("status");--> statement-breakpoint
CREATE INDEX "pacientes_consultorio" ON "pacientes" USING btree ("consultorio_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pagamento_sessoes_sessao" ON "pagamento_sessoes" USING btree ("sessao_id");--> statement-breakpoint
CREATE INDEX "pagamento_sessoes_consultorio" ON "pagamento_sessoes" USING btree ("consultorio_id");--> statement-breakpoint
CREATE INDEX "pagamentos_paciente" ON "pagamentos" USING btree ("paciente_id");--> statement-breakpoint
CREATE INDEX "pagamentos_consultorio" ON "pagamentos" USING btree ("consultorio_id");--> statement-breakpoint
CREATE INDEX "sessoes_paciente" ON "sessoes" USING btree ("paciente_id");--> statement-breakpoint
CREATE INDEX "sessoes_inicio" ON "sessoes" USING btree ("consultorio_id","inicio");--> statement-breakpoint
CREATE UNIQUE INDEX "sessoes_vaga" ON "sessoes" USING btree ("contrato_id","vaga");--> statement-breakpoint
CREATE UNIQUE INDEX "usuarios_email" ON "usuarios" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "usuarios_uid" ON "usuarios" USING btree ("uid_externo");--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "acessos" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "compromissos" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "compromissos_excecoes" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "configuracoes" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "consultorios" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (id = current_setting('app.consultorio_id', true)) WITH CHECK (id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "contas" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "contratos" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "cotacoes" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "eventos_agenda" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "feriados" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "fila_saida" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "integracoes_google" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "lancamentos" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "membros" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "notas" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "pacientes" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "pagamento_sessoes" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "pagamentos" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "sessoes" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "usuarios" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (exists (select 1 from membros m where m.usuario_id = usuarios.id and m.consultorio_id = current_setting('app.consultorio_id', true))) WITH CHECK (exists (select 1 from membros m where m.usuario_id = usuarios.id and m.consultorio_id = current_setting('app.consultorio_id', true)));