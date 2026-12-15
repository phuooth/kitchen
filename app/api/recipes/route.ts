import { GoogleGenAI, Type } from "@google/genai";
import { NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const recipesSchema = {
  type: Type.ARRAY,
  description: "Quick meal ideas that use expiring and forgotten pantry items.",
  items: {
    type: Type.OBJECT,
    properties: {
      title: {
        type: Type.STRING,
        description: "Short recipe name",
      },
      prepMinutes: {
        type: Type.INTEGER,
        description: "Estimated total prep and cook time in minutes",
      },
      usedIngredients: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: "Expiring or ghost pantry items from the user's kitchen used in this recipe",
      },
      steps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: "Concise step-by-step cooking instructions",
      },
    },
    required: ["title", "prepMinutes", "usedIngredients", "steps"],
  },
};

interface RecipeRequestBody {
  expiringItems?: string[];
  ghostItems?: string[];
  allItems?: string[];
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as RecipeRequestBody;
    const expiringItems = Array.isArray(body.expiringItems) ? body.expiringItems : [];
    const ghostItems = Array.isArray(body.ghostItems) ? body.ghostItems : [];
    const allItems = Array.isArray(body.allItems) ? body.allItems : [];

    if (expiringItems.length === 0 && ghostItems.length === 0 && allItems.length === 0) {
      return NextResponse.json(
        { error: "Provide at least one kitchen item to generate recipes." },
        { status: 400 }
      );
    }

    const prompt = [
      "Create up to 3 practical, quick recipes to prevent food waste and lower grocery costs.",
      "Prioritize Expiring Soon items first so they do not spoil, and include Ghost Pantry items so forgotten ingredients get used. Not every item fitting the criteria has to be used, but try to use as many as possible.",
      "Assume basic household staples like salt, black pepper, cooking oil, water, and common spices are available.",
      `Expiring Soon items: ${expiringItems.length > 0 ? expiringItems.join(", ") : "None"}`,
      `Ghost Pantry items (unused 60+ days): ${ghostItems.length > 0 ? ghostItems.join(", ") : "None"}`,
      `Other available items: ${allItems.length > 0 ? allItems.join(", ") : "None"}`,
    ].join("\n");

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: recipesSchema,
      },
    });

    const recipes = JSON.parse(response.text || "[]");
    return NextResponse.json({ recipes });
  } catch (error) {
    console.error("Recipe API Error:", error);
    return NextResponse.json({ error: "Failed to generate recipes" }, { status: 500 });
  }
}