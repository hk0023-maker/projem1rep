-- Masa bahis parametreleri
ALTER TABLE poker_tables
  ADD COLUMN IF NOT EXISTS sb BIGINT NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS bb BIGINT NOT NULL DEFAULT 20;

-- Oyun state'i (her masa için tek satır, JSONB)
CREATE TABLE IF NOT EXISTS table_game_state (
    table_id    UUID PRIMARY KEY REFERENCES poker_tables(id) ON DELETE CASCADE,
    state       JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- El geçmişi (opsiyonel, log için)
CREATE TABLE IF NOT EXISTS hand_history (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    table_id    UUID NOT NULL REFERENCES poker_tables(id) ON DELETE CASCADE,
    hand_no     INT NOT NULL,
    winners     JSONB,
    pot         BIGINT,
    board       JSONB,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_hand_history_table ON hand_history(table_id, hand_no);