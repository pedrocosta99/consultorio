-- ── Permissões do papel das requisições ─────────────────────
GRANT USAGE ON SCHEMA public TO consultorio_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON
	pacientes, contratos, sessoes, contas, pagamentos, pagamento_sessoes, feriados, notas, lancamentos,
	compromissos, compromissos_excecoes, cotacoes, configuracoes, integracoes_google, eventos_agenda, fila_saida
	TO consultorio_app;
--> statement-breakpoint
GRANT SELECT ON consultorios, usuarios, membros TO consultorio_app;
--> statement-breakpoint
-- O registro de acesso só cresce: as requisições não alteram nem apagam.
GRANT SELECT, INSERT ON acessos TO consultorio_app;
--> statement-breakpoint
-- meta_sistema é da instalação: sem acesso pelas requisições.

-- ── Busca ───────────────────────────────────────────────────
-- Sem radicais nem palavras ignoradas (como era no SQLite), e sem acento: "lírio" acha
-- "lirio" e vice-versa. Por ser uma configuração (e não unaccent() no texto), o destaque
-- do trecho mostra a palavra original, com acento.
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
--> statement-breakpoint
CREATE TEXT SEARCH CONFIGURATION public.busca_pt (COPY = simple);
--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION public.busca_pt
	ALTER MAPPING FOR hword, hword_part, word, numword, numhword WITH public.unaccent, simple;
--> statement-breakpoint
ALTER TABLE notas ADD COLUMN busca tsvector GENERATED ALWAYS AS (
	to_tsvector('public.busca_pt', texto || E'\n' || supervisao_texto || E'\n' || tags::text)
) STORED;
--> statement-breakpoint
CREATE INDEX notas_busca ON notas USING gin (busca);
--> statement-breakpoint
ALTER TABLE pacientes ADD COLUMN busca tsvector GENERATED ALWAYS AS (to_tsvector('public.busca_pt', pontos_fixos)) STORED;
--> statement-breakpoint
CREATE INDEX pacientes_busca ON pacientes USING gin (busca);
--> statement-breakpoint

-- ── Fila do Google Agenda ───────────────────────────────────
-- Toda mudança em sessão ou compromisso entra na fila na mesma transação, só se o
-- consultório tiver agenda conectada.
CREATE FUNCTION enfileirar_agenda(p_consultorio text, p_origem text, p_id text) RETURNS void LANGUAGE sql SET search_path = public AS $$
	INSERT INTO fila_saida (consultorio_id, origem, origem_id)
	SELECT p_consultorio, p_origem, p_id
	WHERE EXISTS (SELECT 1 FROM integracoes_google WHERE consultorio_id = p_consultorio);
$$;
--> statement-breakpoint
CREATE FUNCTION fila_sessao() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r sessoes := COALESCE(NEW, OLD);
BEGIN
	PERFORM enfileirar_agenda(r.consultorio_id, 'sessao', r.id);
	RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION fila_compromisso() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r compromissos := COALESCE(NEW, OLD);
BEGIN
	PERFORM enfileirar_agenda(r.consultorio_id, 'compromisso', r.id);
	RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION fila_excecao() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r compromissos_excecoes := COALESCE(NEW, OLD);
BEGIN
	PERFORM enfileirar_agenda(r.consultorio_id, 'compromisso', r.compromisso_id);
	RETURN NULL;
END $$;
--> statement-breakpoint
-- Trocar o apelido muda o título das sessões futuras no Google.
CREATE FUNCTION fila_apelido() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
	PERFORM enfileirar_agenda(NEW.consultorio_id, 'sessao', s.id) FROM sessoes s WHERE s.paciente_id = NEW.id AND s.inicio >= now();
	RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER fila_sessoes AFTER INSERT OR DELETE OR UPDATE OF inicio, duracao_min, estado, paciente_id ON sessoes FOR EACH ROW EXECUTE FUNCTION fila_sessao();
--> statement-breakpoint
CREATE TRIGGER fila_compromissos AFTER INSERT OR UPDATE OR DELETE ON compromissos FOR EACH ROW EXECUTE FUNCTION fila_compromisso();
--> statement-breakpoint
CREATE TRIGGER fila_excecoes AFTER INSERT OR UPDATE OR DELETE ON compromissos_excecoes FOR EACH ROW EXECUTE FUNCTION fila_excecao();
--> statement-breakpoint
CREATE TRIGGER fila_pacientes_apelido AFTER UPDATE OF apelido ON pacientes FOR EACH ROW EXECUTE FUNCTION fila_apelido();
--> statement-breakpoint

-- ── Versão local: um consultório e um usuário (dono) ────────
INSERT INTO consultorios (id, nome, fuso, moeda_principal) VALUES ('cons_local', 'Meu consultório', 'America/Sao_Paulo', 'BRL');
--> statement-breakpoint
INSERT INTO usuarios (id, nome, email) VALUES ('u_local', 'Você', 'local@consultorio.invalid');
--> statement-breakpoint
INSERT INTO membros (consultorio_id, usuario_id, papel) VALUES ('cons_local', 'u_local', 'dono');
--> statement-breakpoint
INSERT INTO configuracoes (consultorio_id) VALUES ('cons_local');
