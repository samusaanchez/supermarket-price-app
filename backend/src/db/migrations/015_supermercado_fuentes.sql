-- External identity is separate from the app's stable store ID.
CREATE TABLE supermercado_fuentes (
  fuente          TEXT NOT NULL,
  identificador   TEXT NOT NULL,
  supermercado_id INT NOT NULL REFERENCES supermercados(id) ON DELETE RESTRICT,
  fuente_url      TEXT NOT NULL,
  evidencia_url   TEXT NOT NULL,
  observado_el    DATE NOT NULL,
  importado_en    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (fuente, identificador),
  UNIQUE (fuente, supermercado_id)
);
