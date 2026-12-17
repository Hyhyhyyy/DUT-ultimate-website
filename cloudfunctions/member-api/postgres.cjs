"use strict";

const { randomUUID } = require("node:crypto");

function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

// Keep the existing roster operations, but scope every query to the frisbee table.
function connect(client) {
  const sql = client.rdb();
  const files = client.storage.from("frisbee-media");
  async function commit(checks, changes) {
    unwrap(await sql.rpc("frisbee_commit", { checks, changes }));
  }

  function collection(kind, transaction, options = {}) {
    const refine = (patch) => collection(kind, transaction, { ...options, ...patch });
    const query = () => sql.from("frisbee_records").select("id,body,revision").eq("kind", kind);
    return {
      where: (filter) => refine({ filter }),
      limit: (limit) => refine({ limit }),
      skip: (offset) => refine({ offset }),
      field: (fields) => refine({ fields }),
      async get() {
        const { offset = 0, limit = 100, filter, fields } = options;
        let request = query();
        if (filter) request = request.contains("body", filter);
        const rows = unwrap(await request.order("id").range(offset, offset + limit - 1));
        return { data: rows.map(({ id, body }) => {
          const doc = { ...body, _id: id };
          return fields ? Object.fromEntries(Object.entries(doc).filter(([key]) => fields[key])) : doc;
        }) };
      },
      async add(body) {
        const id = randomUUID();
        await this.doc(id).set(body);
        return { id };
      },
      doc(id) {
        const write = async (op, body) => {
          const change = { kind, id, op, body };
          if (transaction) transaction.changes.push(change);
          else await commit([], [change]);
        };
        return {
          async get() {
            const [row] = unwrap(await query().eq("id", id).limit(1));
            transaction?.checks.push({ kind, id, revision: row?.revision ?? null });
            return { data: row ? [{ ...row.body, _id: id }] : [] };
          },
          set: (body) => write("set", body),
          update: (body) => write("update", body),
          remove: () => write("remove"),
        };
      },
    };
  }

  const db = {
    collection,
    async runTransaction(callback) {
      for (let attempt = 0; ; attempt++) {
        const tx = { checks: [], changes: [] };
        await callback({ collection: (kind) => collection(kind, tx) });
        try {
          await commit(tx.checks, tx.changes);
          return;
        } catch (error) {
          if (attempt >= 2 || !String(error.code).endsWith("40001")) throw error;
        }
      }
    },
  };
  return {
    database: () => db,
    async uploadFile({ cloudPath, fileContent }) {
      const ext = cloudPath.split(".").pop();
      const contentType = ext === "jpg" ? "image/jpeg" : "image/" + ext;
      unwrap(await files.upload(cloudPath, fileContent, { contentType }));
      return { fileID: cloudPath };
    },
    async deleteFile({ fileList }) {
      unwrap(await files.remove(fileList));
    },
    async getTempFileURL({ fileList }) {
      const urls = unwrap(await files.createSignedUrls(fileList, 3600));
      return { fileList: urls.map(({ path, fullSignedURL }) => ({
        fileID: path,
        // The SDK uses the VPC gateway inside the function. Keep the signature
        // and path intact when handing the link to an external browser.
        tempFileURL: fullSignedURL?.replace(".api-vpc.tcloudbasegateway.com/", ".api.tcloudbasegateway.com/"),
      })) };
    },
  };
}

module.exports = { connect };
