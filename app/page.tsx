"use client";

import React, { useEffect, useRef, useState } from "react";

type Category = "Fridge" | "Freezer" | "Pantry";

interface AnalyzedItem {
  name: string;
  category: Category;
  unopenedShelfLifeDays: number;
  openedShelfLifeDays: number;
  spatialHint?: string;
  freshnessScore: number;
}

interface InventoryItem extends AnalyzedItem {
  id: string;
  addedAt: number;
  lastUsedAt: number;
  isOpened: boolean;
  daysRemaining: number;
}

interface GeneratedRecipe {
  title: string;
  prepMinutes: number;
  usedIngredients: string[];
  steps: string[];
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecognitionConstructorLike {
  new (): SpeechRecognitionLike;
}

const STORAGE_KEY = "kitchen_ai_inventory_v1";
const DAY_MS = 24 * 60 * 60 * 1000;
const GHOST_THRESHOLD_MS = 60 * DAY_MS;
const HELVETICA_FONT = {
  fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
};

const PRODUCE_KEYWORDS = [
  "tomato",
  "tomatoes",
  "apple",
  "apples",
  "banana",
  "bananas",
  "orange",
  "oranges",
  "lemon",
  "lemons",
  "lime",
  "limes",
  "berry",
  "berries",
  "strawberry",
  "strawberries",
  "blueberry",
  "blueberries",
  "raspberry",
  "raspberries",
  "grape",
  "grapes",
  "avocado",
  "avocados",
  "spinach",
  "lettuce",
  "kale",
  "arugula",
  "cucumber",
  "cucumbers",
  "carrot",
  "carrots",
  "potato",
  "potatoes",
  "onion",
  "onions",
  "garlic",
  "pepper",
  "peppers",
  "bell pepper",
  "broccoli",
  "cauliflower",
  "celery",
  "mushroom",
  "mushrooms",
  "zucchini",
  "peach",
  "peaches",
  "pear",
  "pears",
  "mango",
  "mangoes",
  "pineapple",
  "melon",
  "watermelon",
  "herb",
  "herbs",
  "cilantro",
  "parsley",
  "basil",
];

const NON_PRODUCE_WORDS = [
  "paste",
  "sauce",
  "puree",
  "canned",
  "can",
  "jar",
  "dried",
  "powder",
  "juice",
  "chips",
  "soup",
  "ketchup",
];

function isProduceItem(name: string): boolean {
  const normalized = name.toLowerCase();
  if (NON_PRODUCE_WORDS.some((word: string) => normalized.includes(word))) {
    return false;
  }
  return PRODUCE_KEYWORDS.some((keyword: string) => normalized.includes(keyword));
}

function canOpenItem(item: InventoryItem): boolean {
  if (item.isOpened) return false;
  if (isProduceItem(item.name)) return false;
  return item.openedShelfLifeDays > 0;
}

function getCurrentFreshnessScore(
  item: InventoryItem,
  effectiveNowMs: number
): number {
  const totalShelfLife = Math.max(
    1,
    item.isOpened ? item.openedShelfLifeDays : item.unopenedShelfLifeDays
  );
  const realDaysElapsed = Math.max(
    0,
    Math.floor((effectiveNowMs - item.lastUsedAt) / DAY_MS)
  );
  const remainingDelta = Math.max(0, totalShelfLife - item.daysRemaining);
  const totalDaysElapsed = Math.max(realDaysElapsed, remainingDelta);

  const decayPerDay = 10 / totalShelfLife;
  const decayedScore = Math.round(item.freshnessScore - totalDaysElapsed * decayPerDay);

  if (item.daysRemaining <= 0) {
    return 1;
  }
  return Math.max(1, Math.min(10, decayedScore));
}

function matchesIngredient(itemName: string, ingredientName: string): boolean {
  const a = itemName.trim().toLowerCase();
  const b = ingredientName.trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;
  const singularA = a.replace(/e?s$/, "");
  const singularB = b.replace(/e?s$/, "");
  return singularA.length >= 3 && singularA === singularB;
}

function isInventoryItem(value: unknown): value is InventoryItem {
  if (typeof value !== "object" || value === null) return false;

  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    (item.category === "Fridge" ||
      item.category === "Freezer" ||
      item.category === "Pantry") &&
    typeof item.unopenedShelfLifeDays === "number" &&
    typeof item.openedShelfLifeDays === "number" &&
    (item.spatialHint === undefined || typeof item.spatialHint === "string") &&
    typeof item.freshnessScore === "number" &&
    typeof item.addedAt === "number" &&
    typeof item.lastUsedAt === "number" &&
    typeof item.isOpened === "boolean" &&
    typeof item.daysRemaining === "number"
  );
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructorLike | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructorLike;
    webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export default function HomePage() {
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [activeTab, setActiveTab] = useState<"scan" | "inventory">("scan");
  const [filterCategory, setFilterCategory] = useState<"All" | Category>("All");
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [freshnessTargetId, setFreshnessTargetId] = useState<string | null>(null);
  const [recipes, setRecipes] = useState<GeneratedRecipe[]>([]);
  const [expandedRecipeKeys, setExpandedRecipeKeys] = useState<string[]>([]);
  const [cookedRecipeKeys, setCookedRecipeKeys] = useState<string[]>([]);
  const [isGeneratingRecipes, setIsGeneratingRecipes] = useState(false);
  const [nowMs, setNowMs] = useState<number>(0);
  const [simulatedDaysOffset, setSimulatedDaysOffset] = useState<number>(0);
  const [daysInput, setDaysInput] = useState<string>("7");
  const [isInventoryLoaded, setIsInventoryLoaded] = useState(false);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const libraryInputRef = useRef<HTMLInputElement | null>(null);
  const freshnessInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const effectiveNowMs = nowMs > 0 ? nowMs + simulatedDaysOffset * DAY_MS : 0;

  useEffect(() => {
    const initialUpdate = setTimeout(() => setNowMs(Date.now()), 0);
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => {
      clearTimeout(initialUpdate);
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const loadTimer = setTimeout(() => {
      try {
        const savedInventory = localStorage.getItem(STORAGE_KEY);
        if (savedInventory) {
          const parsed: unknown = JSON.parse(savedInventory);
          if (!Array.isArray(parsed) || !parsed.every(isInventoryItem)) {
            throw new Error("Saved inventory has an invalid format.");
          }
          setInventory(parsed);
        }
        setIsInventoryLoaded(true);
      } catch (err: unknown) {
        setStatusMessage(
          err instanceof Error
            ? `Could not load saved items: ${err.message}`
            : "Could not load saved items."
        );
      }
    }, 0);
    return () => clearTimeout(loadTimer);
  }, []);

  useEffect(() => {
    if (!isInventoryLoaded) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(inventory));
    } catch (err: unknown) {
      setTimeout(
        () =>
          setStatusMessage(
            err instanceof Error
              ? `Could not save items: ${err.message}`
              : "Could not save items."
          ),
        0
      );
    }
  }, [inventory, isInventoryLoaded]);

  const convertFileToBase64 = (
    file: File
  ): Promise<{ base64: string; mimeType: string }> => {
    return new Promise(
      (
        resolve: (value: { base64: string; mimeType: string }) => void,
        reject: (reason?: unknown) => void
      ) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || "");
          const commaIndex = result.indexOf(",");
          const base64 = commaIndex >= 0 ? result.slice(commaIndex + 1) : result;
          resolve({
            base64,
            mimeType: file.type || "image/jpeg",
          });
        };
        reader.onerror = () => reject(new Error("Could not read image file."));
        reader.readAsDataURL(file);
      }
    );
  };

  const callAnalyzeApi = async (payload: {
    mode: "receipt" | "voice" | "freshness_check";
    textInput?: string;
    imageBase64?: string;
    mimeType?: string;
    images?: Array<{ base64: string; mimeType: string }>;
  }): Promise<AnalyzedItem[]> => {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = (await res.json()) as { error?: string; items?: AnalyzedItem[] };
    if (!res.ok) {
      throw new Error(data.error || "API request failed");
    }
    return Array.isArray(data.items) ? data.items : [];
  };

  const handleAddItems = async (payload: {
    mode: "receipt" | "voice";
    textInput?: string;
    imageBase64?: string;
    mimeType?: string;
    images?: Array<{ base64: string; mimeType: string }>;
  }) => {
    setIsLoading(true);
    setStatusMessage(null);
    try {
      const extracted = await callAnalyzeApi(payload);
      if (extracted.length === 0) {
        setStatusMessage("No food items detected. Try clearer lighting or speak again.");
        return;
      }

      const now = effectiveNowMs || Date.now();
      const newItems: InventoryItem[] = extracted.map(
        (item: AnalyzedItem, idx: number): InventoryItem => ({
          ...item,
          id: `${now}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
          addedAt: now,
          lastUsedAt: now,
          isOpened: false,
          daysRemaining: Math.max(1, item.unopenedShelfLifeDays),
        })
      );

      setInventory((prev: InventoryItem[]) => [...newItems, ...prev]);
      setStatusMessage(`Added ${newItems.length} item(s) to your kitchen.`);
      setVoiceTranscript("");
      setActiveTab("inventory");
    } catch (err: unknown) {
      setStatusMessage(err instanceof Error ? err.message : "Failed to analyze input.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleScanFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;

    try {
      const encodedImages = await Promise.all(
        files.map((file: File) => convertFileToBase64(file))
      );
      await handleAddItems({
        mode: "receipt",
        images: encodedImages,
      });
    } catch {
      setStatusMessage("Could not process selected photo(s).");
    }
  };

  const toggleVoiceCapture = () => {
    const SpeechRecognitionCtor = getSpeechRecognitionConstructor();
    if (!SpeechRecognitionCtor) {
      setStatusMessage(
        "Voice recognition is not supported in this browser. Type items below instead."
      );
      return;
    }

    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      const spoken = event.results?.[0]?.[0]?.transcript || "";
      setVoiceTranscript((prev: string) => (prev ? `${prev} ${spoken}` : spoken));
    };

    recognition.onerror = () => {
      setIsListening(false);
      setStatusMessage("Microphone error or permission denied.");
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    recognitionRef.current = recognition;
    setIsListening(true);
    setStatusMessage("Listening... speak the groceries you unpacked.");
    recognition.start();
  };

  const handleMarkOpened = (id: string) => {
    const now = effectiveNowMs || Date.now();
    setInventory((prev: InventoryItem[]) =>
      prev.map(
        (item: InventoryItem): InventoryItem =>
          item.id === id
            ? {
                ...item,
                isOpened: true,
                lastUsedAt: now,
                daysRemaining: Math.min(item.daysRemaining, item.openedShelfLifeDays),
              }
            : item
      )
    );
  };

  const triggerFreshnessCheck = (id: string) => {
    setFreshnessTargetId(id);
    freshnessInputRef.current?.click();
  };

  const handleFreshnessFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = freshnessTargetId;
    e.target.value = "";
    setFreshnessTargetId(null);
    if (!file || !targetId) return;

    setIsLoading(true);
    setStatusMessage(null);
    try {
      const { base64, mimeType } = await convertFileToBase64(file);
      const analyzed = await callAnalyzeApi({
        mode: "freshness_check",
        imageBase64: base64,
        mimeType,
      });

      const updated = analyzed[0];
      if (!updated) {
        setStatusMessage("Could not assess freshness from that photo.");
        return;
      }

      const now = effectiveNowMs || Date.now();
      const remainingDays = Math.max(0, updated.unopenedShelfLifeDays);
      setInventory((prev: InventoryItem[]) =>
        prev.map(
          (item: InventoryItem): InventoryItem =>
            item.id === targetId
              ? {
                  ...item,
                  freshnessScore: updated.freshnessScore,
                  unopenedShelfLifeDays: Math.max(1, remainingDays),
                  daysRemaining: remainingDays,
                  lastUsedAt: now,
                }
              : item
        )
      );
      setStatusMessage(
        `Updated freshness score to ${updated.freshnessScore}/10 (${remainingDays}d left).`
      );
    } catch (err: unknown) {
      setStatusMessage(err instanceof Error ? err.message : "Freshness check failed.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleSimulatePassedDays = () => {
    const parsedDays = Math.floor(Number(daysInput));
    if (!Number.isFinite(parsedDays) || parsedDays <= 0) {
      setStatusMessage("Enter a valid number of days greater than 0.");
      return;
    }

    setSimulatedDaysOffset((prev: number) => prev + parsedDays);
    setInventory((prev: InventoryItem[]) =>
      prev.map(
        (item: InventoryItem): InventoryItem => ({
          ...item,
          daysRemaining: Math.max(0, item.daysRemaining - parsedDays),
        })
      )
    );
    setStatusMessage(
      `Simulated ${parsedDays} day(s) passing across your kitchen (total simulated: +${simulatedDaysOffset + parsedDays}d).`
    );
  };

  const handleResetSimulatedTime = () => {
    if (simulatedDaysOffset === 0) return;
    setInventory((prev: InventoryItem[]) =>
      prev.map(
        (item: InventoryItem): InventoryItem => ({
          ...item,
          daysRemaining: Math.min(
            item.isOpened ? item.openedShelfLifeDays : item.unopenedShelfLifeDays,
            item.daysRemaining + simulatedDaysOffset
          ),
        })
      )
    );
    setSimulatedDaysOffset(0);
    setStatusMessage("Reset simulated time back to present day.");
  };

  const handleFinishItem = (id: string) => {
    setInventory((prev: InventoryItem[]) =>
      prev.filter((item: InventoryItem) => item.id !== id)
    );
  };

  const expiringItems = inventory.filter((i: InventoryItem) => i.daysRemaining <= 3);
  const ghostItems =
    effectiveNowMs > 0
      ? inventory.filter(
          (i: InventoryItem) =>
            i.category === "Pantry" &&
            effectiveNowMs - i.lastUsedAt > GHOST_THRESHOLD_MS
        )
      : [];

  const handleGenerateRecipes = async () => {
    setIsGeneratingRecipes(true);
    setStatusMessage(null);
    setExpandedRecipeKeys([]);
    setCookedRecipeKeys([]);
    try {
      const res = await fetch("/api/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expiringItems: expiringItems.map((i: InventoryItem) => i.name),
          ghostItems: ghostItems.map((i: InventoryItem) => i.name),
          allItems: inventory.map((i: InventoryItem) => i.name),
        }),
      });

      const data = (await res.json()) as {
        error?: string;
        recipes?: GeneratedRecipe[];
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not generate recipes.");
      }

      setRecipes(Array.isArray(data.recipes) ? data.recipes : []);
      if (!Array.isArray(data.recipes) || data.recipes.length === 0) {
        setStatusMessage("No recipes returned. Try adding more items first.");
      }
    } catch (err: unknown) {
      setStatusMessage(err instanceof Error ? err.message : "Recipe generation failed.");
    } finally {
      setIsGeneratingRecipes(false);
    }
  };

  const handleViewInstructions = (recipeKey: string) => {
    setExpandedRecipeKeys((prev: string[]) =>
      prev.includes(recipeKey) ? prev : [...prev, recipeKey]
    );
  };

  const handleSelectRecipe = (recipe: GeneratedRecipe, recipeKey: string) => {
    const matchedIds = new Set<string>();
    const removedNames: string[] = [];

    for (const ingredient of recipe.usedIngredients) {
      const match = inventory.find(
        (item: InventoryItem) =>
          !matchedIds.has(item.id) && matchesIngredient(item.name, ingredient)
      );
      if (match) {
        matchedIds.add(match.id);
        removedNames.push(match.name);
      }
    }

    if (matchedIds.size > 0) {
      setInventory((prev: InventoryItem[]) =>
        prev.filter((item: InventoryItem) => !matchedIds.has(item.id))
      );
      setStatusMessage(
        `Chose "${recipe.title}" and removed ${removedNames.join(", ")} from your kitchen.`
      );
    } else {
      setStatusMessage(
        `Chose "${recipe.title}". None of its listed ingredients were still in your kitchen.`
      );
    }

    setCookedRecipeKeys((prev: string[]) =>
      prev.includes(recipeKey) ? prev : [...prev, recipeKey]
    );
  };

  const handleCloseRecipes = () => {
    setRecipes([]);
    setExpandedRecipeKeys([]);
    setCookedRecipeKeys([]);
  };

  const filteredItems = inventory.filter((item: InventoryItem) =>
    filterCategory === "All" ? true : item.category === filterCategory
  );

  return (
    <main style={HELVETICA_FONT} className="min-h-screen bg-stone-50 text-stone-900">
      <div className="mx-auto max-w-xl min-h-screen flex flex-col bg-white shadow-sm border-x border-stone-200">
        {/* Header */}
        <header className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b border-stone-200 px-5 py-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold tracking-tight">kitch</h1>
              <p className="text-sm sm:text-base text-stone-600">
                {inventory.length} item(s) · {expiringItems.length} expiring soon
                {simulatedDaysOffset > 0 ? ` · +${simulatedDaysOffset}d simulated` : ""}
              </p>
            </div>
            <div className="flex rounded-xl bg-stone-100 p-1 text-sm sm:text-base font-semibold">
              <button
                type="button"
                onClick={() => setActiveTab("scan")}
                className={`px-4 py-2 rounded-lg transition ${
                  activeTab === "scan"
                    ? "bg-white text-stone-900 shadow-xs"
                    : "text-stone-600"
                }`}
              >
                Add / Scan
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("inventory")}
                className={`px-4 py-2 rounded-lg transition ${
                  activeTab === "inventory"
                    ? "bg-white text-stone-900 shadow-xs"
                    : "text-stone-600"
                }`}
              >
                Kitchen ({inventory.length})
              </button>
            </div>
          </div>

          {statusMessage && (
            <div className="mt-3 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-sm sm:text-base text-emerald-900">
              {statusMessage}
            </div>
          )}

          {isLoading && (
            <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-sm sm:text-base text-amber-900">
              Loading items...
            </div>
          )}
        </header>

        {/* Hidden file inputs for native mobile camera, photo library, and freshness check */}
        <input
          ref={scanInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleScanFileChange}
          className="hidden"
        />
        <input
          ref={libraryInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleScanFileChange}
          className="hidden"
        />
        <input
          ref={freshnessInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFreshnessFileChange}
          className="hidden"
        />

        {/* Main Content */}
        <div className="flex-1 p-5 space-y-6">
          {activeTab === "scan" ? (
            <>
              <div className="pt-1">
                <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-stone-900 leading-tight">
                  add your items by ...
                </h2>
              </div>

              {/* Section 1: Scanning */}
              <section className="rounded-2xl border border-stone-200 bg-stone-50 p-5 space-y-4">
                <h3 className="text-xl sm:text-2xl font-bold text-stone-900">
                  ... scanning your receipt or items
                </h3>
                <p className="text-base sm:text-lg text-stone-600 leading-relaxed">
                  Snap a photo or pick multiple pictures from your library. Gemini extracts
                  food items, categories, and shelf-life estimates.
                </p>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => scanInputRef.current?.click()}
                    className="flex items-center justify-center rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-semibold py-4 px-4 text-base sm:text-lg transition"
                  >
                    Camera
                  </button>
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => libraryInputRef.current?.click()}
                    className="flex items-center justify-center rounded-xl bg-white hover:bg-stone-100 border border-stone-300 disabled:opacity-50 text-stone-900 font-semibold py-4 px-4 text-base sm:text-lg transition"
                  >
                    Photo Library
                  </button>
                </div>
              </section>

              {/* Section 2: Reading Out Loud */}
              <section className="rounded-2xl border border-stone-200 bg-stone-50 p-5 space-y-4">
                <h3 className="text-xl sm:text-2xl font-bold text-stone-900">
                  ... reading your items out loud
                </h3>
                <p className="text-base sm:text-lg text-stone-600 leading-relaxed">
                  Tap the microphone and read your groceries out loud as you put them away.
                </p>

                <button
                  type="button"
                  disabled={isLoading}
                  onClick={toggleVoiceCapture}
                  className={`w-full flex items-center justify-center rounded-xl font-semibold py-4 px-4 text-base sm:text-lg border transition ${
                    isListening
                      ? "bg-red-600 text-white border-red-600"
                      : "bg-white text-stone-900 border-stone-300 hover:bg-stone-100"
                  }`}
                >
                  {isListening ? "Stop Mic" : "Tap to Speak"}
                </button>
              </section>

              {/* Section 3: Typing Them Out */}
              <section className="rounded-2xl border border-stone-200 bg-stone-50 p-5 space-y-4">
                <h3 className="text-xl sm:text-2xl font-bold text-stone-900">
                  ... or typing them out
                </h3>
                <p className="text-base sm:text-lg text-stone-600 leading-relaxed">
                  Type your groceries below, or edit what you spoke out loud.
                </p>

                <textarea
                  rows={3}
                  value={voiceTranscript}
                  onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                    setVoiceTranscript(e.target.value)
                  }
                  placeholder="e.g., Just unpacked whole milk, baby spinach, chicken breast, and two cans of black beans..."
                  className="w-full rounded-xl border border-stone-300 bg-white p-4 text-base sm:text-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />

                <button
                  type="button"
                  disabled={isLoading || !voiceTranscript.trim()}
                  onClick={() =>
                    handleAddItems({
                      mode: "voice",
                      textInput: voiceTranscript.trim(),
                    })
                  }
                  className="w-full flex items-center justify-center rounded-xl bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white font-semibold py-4 px-4 text-base sm:text-lg transition"
                >
                  Add Items to Kitchen
                </button>
              </section>
            </>
          ) : (
            <>
              <div className="pt-1">
                <h2 className="text-3xl sm:text-4xl font-bold tracking-tight text-stone-900 leading-tight">
                  your kitchen ...
                </h2>
              </div>

              {/* Global Passed Time Simulation */}
              <section className="rounded-2xl border border-stone-200 bg-stone-50 p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg sm:text-xl font-bold text-stone-900">
                    simulate passed time
                  </h3>
                  {simulatedDaysOffset > 0 && (
                    <button
                      type="button"
                      onClick={handleResetSimulatedTime}
                      className="rounded-lg bg-white hover:bg-stone-100 border border-stone-300 px-3 py-1.5 text-sm font-semibold text-stone-800 transition"
                    >
                      Reset (+{simulatedDaysOffset}d)
                    </button>
                  )}
                </div>

                <div className="flex gap-2.5">
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={daysInput}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                      setDaysInput(e.target.value)
                    }
                    aria-label="Number of days to simulate"
                    className="w-28 rounded-xl border border-stone-300 bg-white px-3.5 py-3 text-base sm:text-lg font-semibold text-stone-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                  <button
                    type="button"
                    onClick={handleSimulatePassedDays}
                    className="flex-1 rounded-xl bg-stone-900 hover:bg-stone-800 text-white px-4 py-3 text-base sm:text-lg font-semibold transition"
                  >
                    Advance Days
                  </button>
                </div>
              </section>

              {/* Category Filter Pills */}
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {(["All", "Fridge", "Freezer", "Pantry"] as const).map(
                  (cat: "All" | Category) => {
                    const count =
                      cat === "All"
                        ? inventory.length
                        : inventory.filter((i: InventoryItem) => i.category === cat).length;

                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setFilterCategory(cat)}
                        className={`px-4 py-2.5 rounded-full text-base font-semibold whitespace-nowrap border transition ${
                          filterCategory === cat
                            ? "bg-stone-900 text-white border-stone-900"
                            : "bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100"
                        }`}
                      >
                        {cat} ({count})
                      </button>
                    );
                  }
                )}
              </div>

              {/* Rescue Recipes Section */}
              <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5 space-y-4">
                <div className="space-y-1">
                  <h3 className="text-xl sm:text-2xl font-bold text-stone-900">
                    ... rescue meals before they spoil
                  </h3>
                  <p className="text-base sm:text-lg text-stone-600 leading-relaxed">
                    Uses your {expiringItems.length} expiring item(s) to suggest quick meals.
                  </p>
                </div>

                <button
                  type="button"
                  disabled={isGeneratingRecipes || inventory.length === 0}
                  onClick={handleGenerateRecipes}
                  className="w-full flex items-center justify-center rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-40 text-white text-base sm:text-lg font-semibold py-4 px-4 transition"
                >
                  {isGeneratingRecipes ? "Finding Recipes..." : "Make a Meal"}
                </button>

                {recipes.length > 0 && (
                  <div className="space-y-3 pt-3 border-t border-amber-200">
                    {recipes.map((recipe: GeneratedRecipe, idx: number) => {
                      const recipeKey = `${recipe.title}-${idx}`;
                      const isExpanded = expandedRecipeKeys.includes(recipeKey);
                      const isChosen = cookedRecipeKeys.includes(recipeKey);

                      return (
                        <div
                          key={recipeKey}
                          className={`rounded-xl bg-white border p-4 space-y-3 transition ${
                            isChosen
                              ? "border-emerald-600 ring-1 ring-emerald-600"
                              : "border-stone-200"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <h4 className="text-lg sm:text-xl font-bold text-stone-900">
                              {recipe.title}
                            </h4>
                            <span className="shrink-0 rounded-lg bg-stone-100 px-2.5 py-1 text-sm font-semibold text-stone-600">
                              ~{recipe.prepMinutes} min
                            </span>
                          </div>

                          {recipe.usedIngredients.length > 0 && (
                            <p className="text-sm sm:text-base text-emerald-800 font-semibold">
                              Uses: {recipe.usedIngredients.join(", ")}
                            </p>
                          )}

                          {!isExpanded ? (
                            <button
                              type="button"
                              onClick={() => handleViewInstructions(recipeKey)}
                              className="w-full rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 py-3 px-4 text-base font-semibold text-stone-900 transition"
                            >
                              View Instructions
                            </button>
                          ) : (
                            <>
                              <ol className="list-decimal list-inside space-y-1.5 text-base text-stone-700 leading-relaxed pt-1 border-t border-stone-100">
                                {recipe.steps.map((step: string, stepIdx: number) => (
                                  <li key={stepIdx}>{step}</li>
                                ))}
                              </ol>

                              {!isChosen ? (
                                <button
                                  type="button"
                                  onClick={() => handleSelectRecipe(recipe, recipeKey)}
                                  className="w-full rounded-xl bg-stone-900 hover:bg-stone-800 text-white py-3 px-4 text-base font-semibold transition"
                                >
                                  Select Recipe & Remove Used Items
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={handleCloseRecipes}
                                  className="w-full rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 py-3 px-4 text-base font-semibold transition"
                                >
                                  Close Recipes
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Inventory Items List */}
              {filteredItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-stone-300 bg-stone-50 p-8 text-center space-y-2">
                  <p className="text-xl font-bold text-stone-800">
                    No items in {filterCategory === "All" ? "your kitchen" : filterCategory} yet
                  </p>
                  <p className="text-base text-stone-500">
                    Switch to Add / Scan to snap a receipt, speak, or type your groceries.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {filteredItems.map((item: InventoryItem) => {
                    const isExpiringSoon = item.daysRemaining <= 3;
                    const showFreshness = isProduceItem(item.name);
                    const showOpened = canOpenItem(item);
                    const currentFreshness =
                      showFreshness && effectiveNowMs > 0
                        ? getCurrentFreshnessScore(item, effectiveNowMs)
                        : item.freshnessScore;

                    return (
                      <div
                        key={item.id}
                        className="rounded-2xl border border-stone-200 bg-stone-50 p-5 space-y-4"
                      >
                        <div className="space-y-2">
                          <h3 className="font-bold text-xl sm:text-2xl text-stone-900 leading-snug">
                            {item.name}
                          </h3>

                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-lg bg-white border border-stone-200 px-3 py-1 text-sm font-semibold text-stone-700">
                              {item.category}
                            </span>
                            {item.isOpened && (
                              <span className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-1 text-sm font-semibold text-blue-800">
                                Opened
                              </span>
                            )}
                            {isExpiringSoon && (
                              <span className="rounded-lg bg-amber-100 border border-amber-300 px-3 py-1 text-sm font-semibold text-amber-900">
                                Use Soon
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-4 text-base text-stone-700 pt-0.5">
                            <span className="font-medium">~{item.daysRemaining}d left</span>
                            {showFreshness && (
                              <span className="font-medium">
                                Freshness: {currentFreshness}/10
                              </span>
                            )}
                          </div>

                          {item.spatialHint && (
                            <p className="text-sm sm:text-base text-stone-500">
                              {item.spatialHint}
                            </p>
                          )}
                        </div>

                        {/* Action Controls */}
                        <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-stone-200 text-sm sm:text-base">
                          {showOpened && (
                            <button
                              type="button"
                              onClick={() => handleMarkOpened(item.id)}
                              className="flex items-center justify-center rounded-xl bg-white hover:bg-stone-100 border border-stone-300 px-3.5 py-3 font-semibold text-stone-900 transition"
                            >
                              Opened ({item.openedShelfLifeDays}d)
                            </button>
                          )}

                          {showFreshness && (
                            <button
                              type="button"
                              disabled={isLoading}
                              onClick={() => triggerFreshnessCheck(item.id)}
                              className="flex items-center justify-center rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 px-3.5 py-3 font-semibold text-white transition"
                            >
                              Freshness
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleFinishItem(item.id)}
                            className="flex items-center justify-center rounded-xl bg-white hover:bg-red-50 border border-stone-300 hover:border-red-200 px-3.5 py-3 font-semibold text-stone-800 hover:text-red-700 transition"
                          >
                            Finished
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}
