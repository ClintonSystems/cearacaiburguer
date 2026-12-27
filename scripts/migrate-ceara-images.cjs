const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const dotenv = require("dotenv");

const env = dotenv.parse(fs.readFileSync(".env"));

const CLOUD = "b75gctsi";
const FOLDER = "ceara-acai-burguer/products";
const SLUG = "ceara-acai-burguer";

const upload = process.argv.includes("--upload");

const expected = {
  DATABASE_URL:
    "ep-falling-term-b6bum9j3-pooler.c-2.sa-east-1.aws.neon.tech",
  DIRECT_URL:
    "ep-falling-term-b6bum9j3.c-2.sa-east-1.aws.neon.tech"
};

// Proteção contra utilização de outro banco.
for (const [key, host] of Object.entries(expected)) {
  const url = new URL(env[key]);

  if (url.hostname !== host || url.pathname !== "/neondb") {
    throw new Error("Banco não autorizado.");
  }

  process.env[key] = env[key];
}

if (
  env.CLOUDINARY_CLOUD_NAME !== CLOUD ||
  !env.CLOUDINARY_API_KEY ||
  !env.CLOUDINARY_API_SECRET
) {
  throw new Error("Cloudinary não configurado corretamente.");
}

if (env.ORDERS_ENABLED !== "false") {
  throw new Error("Os pedidos precisam permanecer desabilitados.");
}

const { PrismaClient } = require("@prisma/client");
const cloudinary = require("cloudinary").v2;

const db = new PrismaClient();

cloudinary.config({
  cloud_name: CLOUD,
  api_key: env.CLOUDINARY_API_KEY,
  api_secret: env.CLOUDINARY_API_SECRET,
  secure: true
});

async function main() {
  const restaurant = await db.restaurant.findUniqueOrThrow({
    where: { slug: SLUG }
  });

  const products = await db.product.findMany({
    where: { restaurantId: restaurant.id },
    orderBy: { name: "asc" }
  });

  const publicRoot = fs.realpathSync("public/images");
  const entries = [];

  for (const product of products) {
    if (!product.imageUrl?.startsWith("/images/")) {
      continue;
    }

    if (product.imagePublicId) {
      throw new Error("Imagem local com identificador remoto inesperado.");
    }

    const file = fs.realpathSync(
      path.resolve("public", "." + decodeURIComponent(product.imageUrl))
    );

    if (!file.startsWith(publicRoot + path.sep)) {
      throw new Error("Arquivo fora da pasta autorizada.");
    }

    if (!fs.statSync(file).isFile()) {
      throw new Error("Imagem inválida.");
    }

    const buffer = fs.readFileSync(file);

    const sha = crypto
      .createHash("sha256")
      .update(buffer)
      .digest("hex");

    entries.push({
      id: product.id,
      name: product.name,
      previousUrl: product.imageUrl,
      previousPublicId: product.imagePublicId,
      file,
      bytes: buffer.length,
      sha256: sha,
      expectedPublicId: `${FOLDER}/import-${product.id}-${sha.slice(0, 16)}`,
      uploaded: null
    });
  }

  const bytes = entries.reduce(
    (total, entry) => total + entry.bytes,
    0
  );

  console.table({
    restaurante: restaurant.name,
    totalProdutos: products.length,
    imagensParaCopiar: entries.length,
    tamanhoMB: (bytes / 1024 / 1024).toFixed(2),
    destino: FOLDER,
    modo: upload ? "UPLOAD" : "SIMULAÇÃO"
  });

  if (entries.length !== 86) {
    throw new Error("Quantidade de imagens diferente da esperada.");
  }

  if (!upload) {
    console.log("[OK] Simulação aprovada.");
    console.log("[OK] Nenhum upload executado.");
    console.log("[OK] Banco preservado.");
    return;
  }

  const directory = fs.mkdtempSync(
    path.join(
      path.resolve("backups/migracao-cloudinary"),
      "ceara-"
    )
  );

  const manifestPath = path.join(directory, "manifest.json");

  const manifest = {
    restaurantId: restaurant.id,
    slug: SLUG,
    databaseHost: expected.DIRECT_URL,
    cloud: CLOUD,
    folder: FOLDER,
    entries
  };

  function saveManifest() {
    fs.writeFileSync(
      manifestPath + ".tmp",
      JSON.stringify(manifest, null, 2),
      { mode: 0o600 }
    );

    fs.renameSync(manifestPath + ".tmp", manifestPath);
  }

  saveManifest();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];

    console.log(
      `[${i + 1}/${entries.length}] ${entry.name}`
    );

    const sha = crypto.createHash("sha256")
      .update(fs.readFileSync(entry.file))
      .digest("hex");

    if (sha !== entry.sha256) {
      throw new Error("Imagem alterada durante a operação.");
    }

    await cloudinary.uploader.upload(entry.file, {
      resource_type: "image",
      type: "upload",
      asset_folder: FOLDER,
      public_id: entry.expectedPublicId,
      overwrite: false,
      unique_filename: false,
      timeout: 60000
    });

    // Confere a imagem no ambiente remoto.
    const asset = await cloudinary.api.resource(
      entry.expectedPublicId,
      {
        resource_type: "image",
        type: "upload"
      }
    );

    if (
      asset.public_id !== entry.expectedPublicId ||
      asset.asset_folder !== FOLDER ||
      !asset.secure_url?.startsWith(
        `https://res.cloudinary.com/${CLOUD}/image/upload/`
      )
    ) {
      throw new Error("Destino do upload inesperado.");
    }

    const check = await fetch(asset.secure_url, {
      method: "HEAD",
      signal: AbortSignal.timeout(15000)
    });

    if (
      !check.ok ||
      !check.headers.get("content-type")?.startsWith("image/")
    ) {
      throw new Error("Imagem remota indisponível.");
    }

    entry.uploaded = {
      url: asset.secure_url,
      publicId: asset.public_id,
      bytes: asset.bytes
    };

    saveManifest();

    console.log("[OK] Imagem copiada e verificada.");
  }

  console.log("\n===== RESULTADO =====");
  console.table({
    copiadas: entries.filter(e => e.uploaded).length,
    total: entries.length
  });

  console.log("Manifesto:", manifestPath);
  console.log("[OK] Imagens locais preservadas.");
  console.log("[OK] Banco de dados não alterado.");
}

fs.mkdirSync("backups/migracao-cloudinary", {
  recursive: true,
  mode: 0o700
});

main()
  .catch(error => {
    console.error(
      "[ERRO]",
      error.http_code || error.errorCode || error.code || error.name
    );

    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
