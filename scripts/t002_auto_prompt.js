import 'dotenv/config';
import { GoogleGenAI } from "@google/genai";
import pg from 'pg';

const ai = new GoogleGenAI({}); // reads GEMINI_API_KEY from env by default — confirm in docs
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

async function processProduct(product) {
  const prompt = `You are generating ecommerce content for a grocery store.
Product name: ${product.item_name}
Price: $${product.price}
Brand: ${product.brand}
Size: ${product.size}

Return ONLY valid JSON in this exact shape, no other text:
{
  "category": "one of: Produce, Dairy, Bakery, Frozen, Pantry, Meat, Beverages",
  "description": "2-3 sentence product description, no more than 400 characters",
  "meta_title": "SEO title, max 60 characters",
  "meta_description": "SEO meta description, max 155 characters"
}`;

  const start = Date.now();

  // NOTE: confirm this method name/shape against current @google/genai docs
  const response = await ai.models.generateContent({
    model: "gemini-3.8-flash",
    contents: prompt,
  });

  const elapsedMs = Date.now() - start;
  const text = response.text; // adjust if the SDK returns output differently
  const clean = text.replace(/```json|```/g, "").trim();
  const parsed = JSON.parse(clean);

  // Gemini's usage metadata field name may differ — check response object shape
  const inputTokens = response.usageMetadata?.promptTokenCount ?? null;
  const outputTokens = response.usageMetadata?.candidatesTokenCount ?? null;

  await pool.query(
    `UPDATE products
     SET category_auto = $1,
         description_auto = $2,
         meta_title_auto = $3,
         meta_description_auto = $4,
         auto_gen_time_ms = $5,
         auto_input_tokens = $6,
         auto_output_tokens = $7
     WHERE item_name = $8`,
    [
      parsed.category,
      parsed.description,
      parsed.meta_title,
      parsed.meta_description,
      elapsedMs,
      inputTokens,
      outputTokens,
      product.item_name,
    ]
  );

  console.log(`${product.item_name}: ${elapsedMs}ms, ${inputTokens}in/${outputTokens}out tokens`);
}

async function run() {
  const { rows } = await pool.query('SELECT item_name, price, brand, size FROM products');
  for (const product of rows) {
    await processProduct(product);
  }
  await pool.end();
}

run();