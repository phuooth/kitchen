import {
  GoogleGenAI,
  Type,
  type GenerateContentConfig,
  type Part,
} from "@google/genai";
import { NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const MODELS_TO_TRY = ["gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-neon"];

const analyzeResponseSchema = {
  type: Type.OBJECT,
  properties: {
    items: {
      type: Type.ARRAY,
      description: "Extracted grocery or food items.",
      items: {
        type: Type.OBJECT,
        properties: {
          name: {
            type: Type.STRING,
            description:
              "Clean, normalized food item name, with brand first if present (e.g., 'Tomatoes', 'Whole Milk', 'Yoghurt')",
          },
          category: {
            type: Type.STRING,
            enum: ["Fridge", "Freezer", "Pantry"],
            description: "Storage location for this item",
          },
          unopenedShelfLifeDays: {
            type: Type.INTEGER,
            description: "Estimated days until spoilage while unopened",
          },
          openedShelfLifeDays: {
            type: Type.INTEGER,
            description: "Estimated days until spoilage once opened",
          },
          spatialHint: {
            type: Type.STRING,
            description:
              "For Pantry items, a short tip on where to store/find it (e.g., 'Eye-level dry goods shelf')",
          },
          freshnessScore: {
            type: Type.INTEGER,
            description: "1-10 freshness scale (10 = peak fresh, 1 = spoiled)",
          },
        },
        required: [
          "name",
          "category",
          "unopenedShelfLifeDays",
          "openedShelfLifeDays",
          "freshnessScore",
        ],
      },
    },
  },
  required: ["items"],
};

async function generateWithRetry(
  contents: Array<string | Part>,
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
        const message = err instanceof Error ? err.message : String(err);
        const isTransient =
          message.includes("503") ||
          message.includes("UNAVAILABLE") ||
          message.includes("429") ||
          message.includes("RESOURCE_EXHAUSTED");

        if (!isTransient || attempt === 1) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
      }
    }
  }

  throw lastError;
}

export async function POST(req: Request) {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return NextResponse.json(
        { error: "GEMINI_API_KEY is not configured" },
        { status: 500 }
      );
    }

    const body = (await req.json()) as {
      mode?: string;
      textInput?: string;
      imageBase64?: string;
      mimeType?: string;
      images?: Array<{ base64?: string; mimeType?: string }>;
    };

    const { mode, textInput, imageBase64, mimeType, images } = body;

    let prompt = "";
    if (mode === "receipt" || mode === "voice") {
      prompt = `You are a kitchen inventory assistant. Extract every food or grocery item from the user's typed text, voice transcript, or image(s).
Even if the input is just a few words separated by commas or "and" (for example: "tomatoes, milk and yoghurt"), extract every single food item into the "items" array.
Ignore non-food items.
For each item, estimate realistic unopenedShelfLifeDays and openedShelfLifeDays, choose category ("Fridge", "Freezer", or "Pantry"), set freshnessScore (1-10, default 9 for newly bought items), and include a short spatialHint if category is "Pantry".`;
    } else if (mode === "freshness_check") {
      prompt =
        'Inspect this food item visually for signs of ripening, wilting, bruising, or spoilage. Return one item in "items" with an updated unopenedShelfLifeDays representing remaining days of freshness, openedShelfLifeDays, category, and freshnessScore (1-10).';
    } else {
      return NextResponse.json({ error: "Invalid mode" }, { status: 400 });
    }

    const contents: Array<string | Part> = [prompt];

    if (typeof textInput === "string" && textInput.trim().length > 0) {
      contents.push(`User grocery list: ${textInput.trim()}`);
    }

    if (Array.isArray(images)) {
      for (const img of images) {
        if (img?.base64) {
          contents.push({
            inlineData: {
              data: img.base64,
              mimeType: img.mimeType || "image/jpeg",
            },
          });
        }
      }
    } else if (imageBase64) {
      contents.push({
        inlineData: {
          data: imageBase64,
          mimeType: mimeType || "image/jpeg",
        },
      });
    }

    const response = await generateWithRetry(contents, {
      responseMimeType: "application/json",
      responseSchema: analyzeResponseSchema,
    });

    const rawText = (response.text || "{}").trim();
    const cleanedText = rawText
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "");

    const parsed: unknown = JSON.parse(cleanedText);
    const parsedObj =
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null;

    const items = Array.isArray(parsedObj?.items)
      ? parsedObj.items
      : Array.isArray(parsed)
      ? parsed
      : [];

    if (items.length === 0) {
      console.warn("Analyze returned empty items. Raw model output:", rawText);
    }

    return NextResponse.json({ items });
  } catch (error: unknown) {
    console.error("Gemini API Error:", error);
    return NextResponse.json(
      { error: "Failed to process input" },
      { status: 500 }
    );
  }
}
