CREATE TABLE analysis_request (
  request_id TEXT PRIMARY KEY,
  input_json TEXT NOT NULL CHECK (json_valid(input_json)),
  analysis_id TEXT NOT NULL REFERENCES analysis(id) ON DELETE CASCADE
);
