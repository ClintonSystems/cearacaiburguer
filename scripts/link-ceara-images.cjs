const fs = require("node:fs");
const dotenv = require("dotenv");

const env = dotenv.parse(fs.readFileSync(".env"));
const apply = process.argv.includes("--apply");

const HOST =
  "ep-falling-term-b6bum9j3.c-2.sa-east-1.aws.neon.tech";

const POOL =
  "ep-falling-term-b6bum9j3-pooler.c-2.sa-east-1.aws.neon.tech";

const CLOUD = "b75gctsi";
const SLUG = "ceara-acai-burguer";
const FOLDER = "ceara-acai-burguer/products";

const manifest = JSON.parse(
  fs.readFileSync(
    "backups/migracao-cloudinary/ceara-jpZfZX/manifest.json",
    "utf8"
  )
);

// Protege os demais bancos.

for (const [key, host] of Object.entries({
  DATABASE_URL: POOL,
  DIRECT_URL: HOST
})) {
  const url = new URL(env[key]);

  if (url.hostname !== host || url.pathname !== "/neondb") {
    throw new Error("Banco não autorizado.");
  }

  process.env[key] = env[key];
}

if (
  manifest.databaseHost !== HOST ||
  manifest.slug !== SLUG ||
  manifest.cloud !== CLOUD ||
  manifest.folder !== FOLDER ||
  manifest.entries.length !== 86 ||
  env.ORDERS_ENABLED !== "false"
) {
  throw new Error("Manifesto ou ambiente inválido.");
}

const { PrismaClient } = require("@prisma/client");

const db = new PrismaClient();

async function main() {
  const restaurant = await db.restaurant.findUniqueOrThrow({
    where: { slug: SLUG }
  });

  if (restaurant.id !== manifest.restaurantId) {
    throw new Error("Restaurante divergente.");
  }

  const products = await db.product.findMany({
    where: { restaurantId: restaurant.id }
  });

  const ids = new Set();
  const publicIds = new Set();

  for (const entry of manifest.entries) {
    const product = products.find(p => p.id === entry.id);

    const expectedId =
      `${FOLDER}/import-${entry.id}-${entry.sha256.slice(0, 16)}`;

    if (
      !product ||
      !entry.uploaded ||
      typeof entry.previousUrl !== "string" ||
      !entry.previousUrl.startsWith("/images/") ||
      entry.previousPublicId !== null ||
      entry.uploaded.publicId !== expectedId ||
      ids.has(entry.id) ||
      publicIds.has(entry.uploaded.publicId) ||
      product.imageUrl !== entry.previousUrl ||
      product.imagePublicId !== entry.previousPublicId
    ) {
      throw new Error("Referência divergente.");
    }

    const url = new URL(entry.uploaded.url);

    if (
      url.protocol !== "https:" ||
      url.hostname !== "res.cloudinary.com" ||
      !url.pathname.startsWith(`/${CLOUD}/image/upload/`) ||
      !decodeURIComponent(url.pathname).includes(`/${expectedId}.`)
    ) {
      throw new Error("URL remota inválida.");
    }

    ids.add(entry.id);
    publicIds.add(entry.uploaded.publicId);
  }

  console.table({
    restaurante: restaurant.name,
    referenciasValidadas: manifest.entries.length,
    modo: apply ? "APLICAÇÃO" : "SIMULAÇÃO"
  });

  if (!apply) {
    console.log("[OK] Simulação aprovada.");
    console.log("[OK] Nenhum registro alterado.");
    return;
  }

  const updated = await db.$transaction(async (tx) => {
    let count = 0;

    for (const entry of manifest.entries) {
      const result = await tx.product.updateMany({
        where: {
          id: entry.id,
          restaurantId: restaurant.id,
          imageUrl: entry.previousUrl,
          imagePublicId: entry.previousPublicId
        },
        data: {
          imageUrl: entry.uploaded.url,
          imagePublicId: entry.uploaded.publicId
        }
      });

      if (result.count !== 1) {
        throw new Error("Atualização inconsistente.");
      }

      count += result.count;
    }

    if (count !== 86) {
      throw new Error("Atualização incompleta.");
    }

    return count;
  }, {
    isolationLevel: "Serializable",
    maxWait: 10000,
    timeout: 180000
  });

  console.log("[OK] Referências atualizadas:", updated);

  const final = await db.product.findMany({
    where: { restaurantId: restaurant.id }
  });

  console.table({
    totalProdutos: final.length,
    imagensLocais: final.filter(
      p => p.imageUrl.startsWith("/images/")
    ).length,
    imagensCloudinary: final.filter(
      p => p.imageUrl.startsWith(
        `https://res.cloudinary.com/${CLOUD}/`
      )
    ).length
  });

  console.log("[OK] Preços e comissões preservados.");
  console.log("[OK] Imagens locais preservadas.");
  console.log("[OK] Banco do Iluminado Café preservado.");
}

main()
  .catch(error => {
    console.error("[ERRO]", error.code || error.name);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
