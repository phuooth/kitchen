import {GoogleGenAI, Type} from "@google/genai"; //official sdk client, type = helper object for json defining - str, int or arr
import {NextResponse} from "next/server"; //json responses

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const inventorySchema = {
  type: Type.ARRAY,
  description: "List of food items extracted or analyzed.",
  items: {
    type: Type.OBJECT,
    properties: {
      name: { 
        type: Type.STRING, 
        description: "Clean, normalized food item name (e.g., 'Whole Milk', 'Baby Spinach')" 
      },
      category: {
        type: Type.STRING,
        enum: ["Fridge", "Freezer", "Pantry"],
        description: "Best storage location for this item",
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
        description: "For Pantry items, a short tip on where to store/find it (e.g., 'Eye-level spice rack')",
      },
      freshnessScore: {
        type: Type.INTEGER,
        description: "1-10 scale based on visual inspection (10 = peak fresh, 1 = spoiled)",
      },
    },
    required: ["name", "category", "unopenedShelfLifeDays", "openedShelfLifeDays", "freshnessScore"],
  },
};

export async function POST(req: Request) {
  try {
    const { mode, textInput, imageBase64, mimeType } = await req.json();

    let prompt = "";
    if (mode === "receipt" || mode === "voice") {
      prompt = `Extract all grocery/food items from this ${mode}. Ignore non-food items. Estimate realistic unopened vs. opened shelf life in days.`;
    } else if (mode === "freshness_check") {
      prompt = `Inspect this food item visually for signs of ripening, wilting, bruising, or spoilage. Return an updated unopenedShelfLifeDays representing remaining days of freshness, and a freshnessScore from 1-10.`;
    }

    // Build multimodal payload
    const contents: any[] = [prompt];
    if (textInput) contents.push(textInput);
    if (imageBase64) {
      contents.push({
        inlineData: {
          data: imageBase64,
          mimeType: mimeType || "image/jpeg",
        },
      });
    }

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: contents,
      config: {
        responseMimeType: "application/json",
        responseSchema: inventorySchema,
      },
    });

    const parsedItems = JSON.parse(response.text || "[]");
    return NextResponse.json({ items: parsedItems });
  } catch (error) {
    console.error("Gemini API Error:", error);
    return NextResponse.json({ error: "Failed to process input" }, { status: 500 });
  }
}