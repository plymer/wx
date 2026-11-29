import * as fs from "fs";
import path from "path";
import { sql } from "drizzle-orm";
import { pgDb } from "../services/database.js";

async function parseAndRunSQL(sqlFilePath: string) {
  const sqlString = fs.readFileSync(sqlFilePath).toString();
  await pgDb
    ?.execute(sql.raw(sqlString))
    .catch((error) => console.error(`Error executing ${sqlFilePath}: ${(error as Error).stack}`))
    .finally(() => console.log(`Completed ${sqlFilePath}`));
}

const basePath = path.join(path.resolve("."), "src/db/functions");
const sqlFiles = fs.readdirSync(basePath).sort((a, b) => a.localeCompare(b));

for (const sql of sqlFiles) {
  const filePath = path.join(basePath, sql);
  await parseAndRunSQL(filePath);
}

process.exit(0);
