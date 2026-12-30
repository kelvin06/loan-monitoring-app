// All SQL lives in this module (docs/data-model.md, "Isolation").
// Functions that read or write a lender's data take the session context first
// and scope by ctx.lenderId / ctx.borrowerId, never by an id from the request.

/** Throws when D1 does not answer or the schema has not been applied. */
export async function pingDatabase(db: D1Database): Promise<void> {
  await db.prepare('SELECT 1 FROM lenders LIMIT 1').first()
}
