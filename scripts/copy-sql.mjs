// tsc only emits JavaScript, but the server reads its SQL files at startup.
import { cpSync } from "node:fs";

cpSync("src/db/schema.sql", "dist/db/schema.sql");
cpSync("src/db/migrations", "dist/db/migrations", { recursive: true });
