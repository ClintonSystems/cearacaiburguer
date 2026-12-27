const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const { PrismaClient } = require("@prisma/client");

const APPLY = process.argv.includes("--apply");

if (!process.cwd().endsWith("/cearacaiburguer.com.br")) {
  throw new Error("Projeto incorreto.");
}

const config = dotenv.parse(fs.readFileSync(".env"));

const pooled = new URL(config.DATABASE_URL);
const direct = new URL(config.DIRECT_URL);

if (
  pooled.hostname !==
    "ep-falling-term-b6bum9j3-pooler.c-2.sa-east-1.aws.neon.tech" ||
  direct.hostname !==
    "ep-falling-term-b6bum9j3.c-2.sa-east-1.aws.neon.tech" ||
  pooled.pathname !== "/neondb" ||
  direct.pathname !== "/neondb" ||
  config.ORDERS_ENABLED !== "false"
) {
  throw new Error("Ambiente não autorizado.");
}

const catalog = JSON.parse(
  fs.readFileSync(
    "data/cardapio-ceara-acai-burguer.json",
    "utf8"
  )
);

const publicDir = path.resolve("public");
const imagesDir = path.join(publicDir, "images");

function listFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => {
      const fullPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        return listFiles(fullPath);
      }

      return entry.isFile() ? [fullPath] : [];
    });
}

const imageFiles = listFiles(imagesDir).filter(
  file => path.extname(file).toLowerCase() === ".webp"
);

function normalize(value) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function exactName(value) {
  return value.normalize("NFC").toLowerCase();
}

function verifyWebp(file) {
  const bytes = fs.readFileSync(file);

  if (
    bytes.length < 12 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WEBP"
  ) {
    throw new Error("Arquivo WebP inválido: " + file);
  }
}

function publicUrl(file) {
  return "/" + path.relative(publicDir, file)
    .split(path.sep)
    .map(encodeURIComponent)
    .join("/");
}

function resolveImage(oldPath) {
  const stem = path.parse(decodeURIComponent(oldPath)).name;

  const exact = imageFiles.filter(file =>
    exactName(path.parse(file).name) === exactName(stem)
  );

  const matches = exact.length > 0
    ? exact
    : imageFiles.filter(file =>
        normalize(path.parse(file).name) === normalize(stem)
      );

  if (matches.length !== 1) {
    throw new Error("Imagem não resolvida: " + oldPath);
  }

  verifyWebp(matches[0]);

  return publicUrl(matches[0]);
}

const logo = path.join(imagesDir, "ceara-acai-logo.webp");

verifyWebp(logo);

const logoUrl = publicUrl(logo);

const categories = catalog.categories.map(category => ({
  name: category.name,

  products: category.products.map(product => {
    const pending = product.priceInCents === null;

    const priceInCents = pending
      ? product.displayPriceInCents
      : product.priceInCents;

    if (
      !Number.isSafeInteger(priceInCents) ||
      priceInCents <= 0 ||
      priceInCents > 10000000
    ) {
      throw new Error("Preço inválido: " + product.name);
    }

    const description = [
      product.description,
      product.imageDisclaimer
    ].filter(Boolean).join("\n\n");

    return {
      name: product.name,
      description,
      price: priceInCents / 100,
      imageUrl: resolveImage(product.imagePath),
      ingredients: [],
      isAvailable: !pending
    };
  })
}));

const allProducts = categories.flatMap(
  category => category.products
);

if (categories.length !== 10 || allProducts.length !== 86) {
  throw new Error("Quantidade inesperada no catálogo.");
}

console.table(categories.map(category => ({
  categoria: category.name,
  produtos: category.products.length
})));

const pending = allProducts.filter(product => !product.isAvailable);

console.log("\n===== RESUMO =====");

console.table({
  categorias: categories.length,
  produtos: allProducts.length,
  disponiveis: allProducts.length - pending.length,
  aguardandoConferencia: pending.length
});

console.table(pending.map(product => ({
  produto: product.name,
  precoProvisorio: product.price
})));

if (!APPLY) {
  console.log("[OK] Simulação aprovada.");
  console.log("[OK] Banco de dados não foi alterado.");
  process.exit(0);
}

const db = new PrismaClient({
  datasources: {
    db: { url: config.DIRECT_URL }
  }
});

async function main() {
  await db.$transaction(async tx => {
    const counts = [
      await tx.restaurant.count(),
      await tx.menuCategory.count(),
      await tx.product.count(),
      await tx.order.count(),
      await tx.payment.count(),
      await tx.commission.count()
    ];

    if (counts.some(count => count !== 0)) {
      throw new Error("Banco não está vazio. Importação interrompida.");
    }

    const restaurant = await tx.restaurant.create({
      data: {
        name: "Ceará Açaí Burguer",
        slug: "ceara-acai-burguer",
        description: "Sanduíches, açaí, vitaminas e porções.",

        avatarImageUrl: logoUrl,
        coverImageUrl: logoUrl,

        deliveryAddress: catalog.restaurant.addressFromHtml,
        deliveryEnabled: false,

        commissionEnabled: false,
        commissionRateBps: 1000
      }
    });

    for (const category of categories) {
      const created = await tx.menuCategory.create({
        data: {
          name: category.name,
          restaurantId: restaurant.id
        }
      });

      const result = await tx.product.createMany({
        data: category.products.map(product => ({
          ...product,
          restaurantId: restaurant.id,
          menuCategoryId: created.id
        }))
      });

      if (result.count !== category.products.length) {
        throw new Error("Quantidade importada divergente.");
      }

      console.log("[OK]", category.name, result.count);
    }

    const total = await tx.product.count({
      where: { restaurantId: restaurant.id }
    });

    if (total !== 86) {
      throw new Error("Importação incompleta.");
    }

  }, {
    maxWait: 10000,
    timeout: 60000,
    isolationLevel: "Serializable"
  });

  console.log("[OK] Restaurante e cardápio importados.");
  console.log("[OK] Preços originais preservados.");
  console.log("[OK] Comissão e pedidos continuam desabilitados.");
}

main()
  .catch(error => {
    console.error("[ERRO] Importação interrompida:", error.code || error.name);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
