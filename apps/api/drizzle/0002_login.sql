CREATE TABLE "convites" (
	"id" text PRIMARY KEY NOT NULL,
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"email" text NOT NULL,
	"papel" text NOT NULL,
	"token_hash" text NOT NULL,
	"expira_em" timestamp(3) with time zone NOT NULL,
	"aceito_em" timestamp(3) with time zone,
	"criado_por" text,
	"criado_em" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "convites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "preferencias" (
	"consultorio_id" text DEFAULT current_setting('app.consultorio_id', true) NOT NULL,
	"usuario_id" text NOT NULL,
	"dados" jsonb NOT NULL,
	CONSTRAINT "preferencias_consultorio_id_usuario_id_pk" PRIMARY KEY("consultorio_id","usuario_id")
);
--> statement-breakpoint
ALTER TABLE "preferencias" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "convites" ADD CONSTRAINT "convites_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preferencias" ADD CONSTRAINT "preferencias_consultorio_id_consultorios_id_fk" FOREIGN KEY ("consultorio_id") REFERENCES "public"."consultorios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preferencias" ADD CONSTRAINT "preferencias_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "convites_token" ON "convites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "convites_consultorio" ON "convites" USING btree ("consultorio_id");--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "convites" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
CREATE POLICY "do_consultorio" ON "preferencias" AS PERMISSIVE FOR ALL TO "consultorio_app" USING (consultorio_id = current_setting('app.consultorio_id', true)) WITH CHECK (consultorio_id = current_setting('app.consultorio_id', true));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON convites, preferencias TO consultorio_app;
--> statement-breakpoint
-- Remover alguém do consultório. Entrar é só pelo convite, na conexão do dono das tabelas.
GRANT DELETE ON membros TO consultorio_app;
