import {
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type ContentListUnion,
  type GenerateContentConfig,
  type Part,
} from "@google/genai";
import { NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const MODELS_TO_TRY = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
];

const analyzedItemSchema = {
  type: Type.OBJECT,
  properties: {
    name: {
      type: Type.STRING,
      description:
        "Clean food item name in natural English while preserving any brand name in its native language (e.g., 'Madeta mléko polotučné' -> 'Madeta semi-skimmed milk')",
    },
    category: {
      type: Type.STRING,
      enum: ["Fridge", "Freezer", "Pantry"],
      description: "Best storage category for the item",
    },
    isProduce: {
      type: Type.BOOLEAN,
      description:
        "True if the item is fresh produce (fresh fruit, vegetable, or fresh herb); false for packaged, canned, jarred, dried, or processed foods",
    },
    unopenedShelfLifeDays: {
      type: Type.INTEGER,
      description: "Estimated shelf life in days when unopened",
    },
    openedShelfLifeDays: {
      type: Type.INTEGER,
      description: "Estimated shelf life in days after opening (0 if not applicable)",
    },
    spatialHint: {
      type: Type.STRING,
      description: "Optional brief storage location tip in English",
    },
    freshnessScore: {
      type: Type.INTEGER,
      description: "Freshness score from 1 (spoiled) to 10 (peak freshness)",
    },
  },
  required: [
    "name",
    "category",
    "isProduce",
    "unopenedShelfLifeDays",
    "openedShelfLifeDays",
    "freshnessScore",
  ],
};

const itemsResponseSchema = {
  type: Type.ARRAY,
  description: "Extracted food items with shelf-life and freshness estimates.",
  items: analyzedItemSchema,
};

interface AnalyzeRequestBody {
  mode?: "receipt" | "voice" | "freshness_check";
  textInput?: string;
  imageBase64?: string;
  mimeType?: string;
  images?: Array<{ base64: string; mimeType: string }>;
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED");
}

async function generateWithRetry(
  contents: ContentListUnion,
  config: GenerateContentConfig
) {
  let lastError: unknown;

  for (const model of MODELS_TO_TRY) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await ai.models.generateContent({
          model,
          contents,
          config,
        });
      } catch (err: unknown) {
        lastError = err;
        // Fail fast on 429 quota limits and jump immediately to the next model
        if (isQuotaError(err)) {
          break;
        }
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
    }
  }

  throw lastError;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as AnalyzeRequestBody;
    const mode = body.mode;

    if (mode !== "receipt" && mode !== "voice" && mode !== "freshness_check") {
      return NextResponse.json(
        { error: "Invalid mode. Expected receipt, voice, or freshness_check." },
        { status: 400 }
      );
    }

    const parts: Part[] = [];

    if (mode === "freshness_check") {
      if (!body.imageBase64) {
        return NextResponse.json(
          { error: "Image data is required for freshness_check." },
          { status: 400 }
        );
      }
      parts.push({
        inlineData: {
          data: body.imageBase64,
          mimeType: body.mimeType || "image/jpeg",
        },
      });
      parts.push({
        text: "Assess the visual freshness of this food item on a scale of 1 to 10, provide its name in natural English (keeping any brand name in its native language), indicate isProduce (true for fresh fruit, vegetable, or fresh herb; false otherwise), and estimate unopenedShelfLifeDays as the remaining days until spoilage. Return a single-item array matching the schema.",
      });
    } else if (mode === "receipt") {
      const encodedImages =
        Array.isArray(body.images) && body.images.length > 0
          ? body.images
          : body.imageBase64
          ? [{ base64: body.imageBase64, mimeType: body.mimeType || "image/jpeg" }]
          : [];

      if (encodedImages.length === 0) {
        return NextResponse.json(
          { error: "At least one image is required for receipt mode." },
          { status: 400 }
        );
      }

      for (const img of encodedImages) {
        parts.push({
          inlineData: {
            data: img.base64,
            mimeType: img.mimeType || "image/jpeg",
          },
        });
      }
      parts.push({
        text: "Extract all food and grocery items from the receipt or photo(s). Translate the generic food/product descriptions into natural, standard English regardless of the language on the receipt or packaging (expand abbreviated receipt lines like Czech grocery receipts into clear English food names, and skip non-food items like bags or deposits), while keeping any brand names in their original native language (e.g., 'Madeta semi-skimmed milk'). Categorize each as Fridge, Freezer, or Pantry, set isProduce (true for fresh produce like fresh fruits, vegetables, and fresh herbs; false for packaged/canned/jarred/dried/processed items), estimate unopenedShelfLifeDays and openedShelfLifeDays, include a concise spatialHint in English if helpful, and set freshnessScore from 1 to 10.",
      });
    } else {
      const textInput = (body.textInput || "").trim();
      if (!textInput) {
        return NextResponse.json(
          { error: "Text input is required for voice/text mode." },
          { status: 400 }
        );
      }
      parts.push({
        text: `Extract all food and grocery items mentioned in this text: "${textInput}". Translate the generic food/product descriptions into natural, standard English regardless of the input language, while keeping any brand names in their original native language. Categorize each as Fridge, Freezer, or Pantry, set isProduce (true for fresh produce like fresh fruits, vegetables, and fresh herbs; false for packaged/canned/jarred/dried/processed items), estimate unopenedShelfLifeDays and openedShelfLifeDays, include a concise spatialHint in English if helpful, and set freshnessScore from 1 to 10.`,
      });
    }

    const response = await generateWithRetry(parts, {
      responseMimeType: "application/json",
      responseSchema: itemsResponseSchema,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.LOW,
      },
    });

    const items = JSON.parse(response.text || "[]");
    return NextResponse.json({ items });
  } catch (error: unknown) {
    console.error("Analyze API Error:", error);
    const quotaHit = isQuotaError(error);
    return NextResponse.json(
      {
        error: quotaHit
          ? "Gemini API quota exceeded across models. Wait a bit or enable billing in Google AI Studio."
          : "Failed to process input",
      },
      { status: quotaHit ? 429 : 500 }
    );
  }
}
