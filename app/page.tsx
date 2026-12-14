"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  Mic,
  MicOff,
  PackageOpen,
  Clock,
  MapPin,
  Trash2,
  Sparkles,
  RefreshCw,
} from "lucide-react";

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
const GHOST_THRESHOLD_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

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
  const [isGeneratingRecipes, setIsGeneratingRecipes] = useState(false);
  const [nowMs, setNowMs] = useState<number>(0);

  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const freshnessInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  // Load saved inventory from localStorage
  useEffect(() => {
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  // Persist inventory changes to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(inventory));
    } catch {
      // Ignore storage errors
    }
  }, [inventory]);

  const convertFileToBase64 = (
    file: File
  ): Promise<{ base64: string; mimeType: string }> => {
    return new Promise((resolve, reject) => {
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
    });
  };

  const callAnalyzeApi = async (payload: {
    mode: "receipt" | "voice" | "freshness_check";
    textInput?: string;
    imageBase64?: string;
    mimeType?: string;
  }): Promise<AnalyzedItem[]> => {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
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
  }) => {
    setIsLoading(true);
    setStatusMessage(null);
    try {
      const extracted = await callAnalyzeApi(payload);
      if (extracted.length === 0) {
        setStatusMessage("No food items detected. Try clearer lighting or speak again.");
        return;
      }

      const now = Date.now();
      const newItems: InventoryItem[] = extracted.map((item, idx) => ({
        ...item,
        id: `${now}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        addedAt: now,
        lastUsedAt: now,
        isOpened: false,
        daysRemaining: Math.max(1, item.unopenedShelfLifeDays),
      }));

      setInventory((prev) => [...newItems, ...prev]);
      setStatusMessage(`Added ${newItems.length} item(s) to your kitchen.`);
      setVoiceTranscript("");
      setActiveTab("inventory");
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Failed to analyze input.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleScanFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    try {
      const { base64, mimeType } = await convertFileToBase64(file);
      await handleAddItems({
        mode: "receipt",
        imageBase64: base64,
        mimeType,
      });
    } catch {
      setStatusMessage("Could not process photo.");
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

    recognition.onresult = (event) => {
      const spoken = event.results?.[0]?.[0]?.transcript || "";
      setVoiceTranscript((prev) => (prev ? `${prev} ${spoken}` : spoken));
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
    const now = Date.now();
    setInventory((prev) =>
      prev.map((item) =>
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

  const handleUseItem = (id: string) => {
    const now = Date.now();
    setInventory((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              lastUsedAt: now,
              daysRemaining: Math.max(0, item.daysRemaining - 1),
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

      const now = Date.now();
      setInventory((prev) =>
        prev.map((item) =>
          item.id === targetId
            ? {
                ...item,
                freshnessScore: updated.freshnessScore,
                daysRemaining: Math.max(0, updated.unopenedShelfLifeDays),
                lastUsedAt: now,
              }
            : item
        )
      );
      setStatusMessage(
        `Updated freshness score to ${updated.freshnessScore}/10 (${updated.unopenedShelfLifeDays}d left).`
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Freshness check failed.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleSimulateGhostAge = (id: string) => {
    const baseline = nowMs || Date.now();
    setInventory((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              lastUsedAt: baseline - GHOST_THRESHOLD_MS - 1000,
            }
          : item
      )
    );
  };

  const handleDeleteItem = (id: string) => {
    setInventory((prev) => prev.filter((item) => item.id !== id));
  };

  const expiringItems = inventory.filter((i) => i.daysRemaining <= 3);
  const ghostItems =
    nowMs > 0
      ? inventory.filter(
          (i) => i.category === "Pantry" && nowMs - i.lastUsedAt > GHOST_THRESHOLD_MS
        )
      : [];
  
  const handleGenerateRecipes = async () => {
    setIsGeneratingRecipes(true);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/recipes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expiringItems: expiringItems.map((i) => i.name),
          ghostItems: ghostItems.map((i) => i.name),
          allItems: inventory.map((i) => i.name),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Could not generate recipes.");
      }

      setRecipes(Array.isArray(data.recipes) ? data.recipes : []);
      if (!Array.isArray(data.recipes) || data.recipes.length === 0) {
        setStatusMessage("No recipes returned. Try adding more items first.");
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : "Recipe generation failed.");
    } finally {
      setIsGeneratingRecipes(false);
    }
  };

  const filteredItems = inventory.filter((item) =>
    filterCategory === "All" ? true : item.category === filterCategory
  );

  return (
    <main className="min-h-screen bg-stone-50 text-stone-900">
      <div className="mx-auto max-w-md min-h-screen flex flex-col bg-white shadow-sm border-x border-stone-200">
        {/* Header */}
        <header className="sticky top-0 z-10 bg-white/95 backdrop-blur border-b border-stone-200 px-4 py-3">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-lg font-bold tracking-tight">KitchenAI</h1>
              <p className="text-xs text-stone-500">
                {inventory.length} items · {expiringItems.length} expiring soon · {ghostItems.length} ghost
              </p>
            </div>
            <div className="flex rounded-lg bg-stone-100 p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => setActiveTab("scan")}
                className={`px-3 py-1.5 rounded-md transition ${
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
                className={`px-3 py-1.5 rounded-md transition ${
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
            <div className="mt-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-900">
              {statusMessage}
            </div>
          )}

          {isLoading && (
            <div className="mt-2 flex items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              Analyzing with Gemini...
            </div>
          )}
        </header>

        {/* Hidden file inputs for native mobile camera */}
        <input
          ref={scanInputRef}
          type="file"
          accept="image/*"
          capture="environment"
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
        <div className="flex-1 p-4 space-y-4">
          {activeTab === "scan" ? (
            <>
              {/* Camera Scan Card */}
              <section className="rounded-2xl border border-stone-200 bg-stone-50 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Camera className="h-5 w-5 text-emerald-700" />
                  <h2 className="font-semibold text-sm">Scan Receipt or Fridge Shelf</h2>
                </div>
                <p className="text-xs text-stone-600">
                  Snap a grocery receipt or fridge shelf. Gemini extracts food items,
                  categories, and unopened vs. opened shelf-life estimates.
                </p>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => scanInputRef.current?.click()}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-medium py-3 px-4 text-sm transition"
                >
                  <Camera className="h-4 w-4" />
                  Open Camera to Scan
                </button>
              </section>

              {/* Voice Unpacking Card */}
              <section className="rounded-2xl border border-stone-200 bg-stone-50 p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Mic className="h-5 w-5 text-stone-800" />
                  <h2 className="font-semibold text-sm">Voice Unpacking Note</h2>
                </div>
                <p className="text-xs text-stone-600">
                  Speak naturally as you put groceries away, or type items below.
                </p>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={toggleVoiceCapture}
                    className={`flex-1 flex items-center justify-center gap-2 rounded-xl font-medium py-2.5 px-3 text-sm border transition ${
                      isListening
                        ? "bg-red-600 text-white border-red-600"
                        : "bg-white text-stone-900 border-stone-300 hover:bg-stone-100"
                    }`}
                  >
                    {isListening ? (
                      <>
                        <MicOff className="h-4 w-4" />
                        Stop Mic
                      </>
                    ) : (
                      <>
                        <Mic className="h-4 w-4" />
                        Speak Groceries
                      </>
                    )}
                  </button>
                </div>

                <textarea
                  rows={3}
                  value={voiceTranscript}
                  onChange={(e) => setVoiceTranscript(e.target.value)}
                  placeholder="e.g., Just unpacked whole milk, baby spinach, chicken breast, and two cans of black beans..."
                  className="w-full rounded-xl border border-stone-300 bg-white p-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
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
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-stone-900 hover:bg-stone-800 disabled:opacity-40 text-white font-medium py-3 px-4 text-sm transition"
                >
                  <Sparkles className="h-4 w-4" />
                  Add Items to Kitchen
                </button>
              </section>
            </>
          ) : (
            <>
              {/* Category Filter Pills */}
              <div className="flex gap-2 overflow-x-auto pb-1">
                {(["All", "Fridge", "Freezer", "Pantry"] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFilterCategory(cat)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap border transition ${
                      filterCategory === cat
                        ? "bg-stone-900 text-white border-stone-900"
                        : "bg-white text-stone-700 border-stone-200 hover:bg-stone-100"
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {/* Rescue Recipes Trigger */}
              <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-stone-900">Rescue Recipes</h2>
                    <p className="text-xs text-stone-600">
                      Targets {expiringItems.length} expiring item(s) and {ghostItems.length} ghost pantry item(s).
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isGeneratingRecipes || inventory.length === 0}
                    onClick={handleGenerateRecipes}
                    className="shrink-0 inline-flex items-center gap-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-40 text-white text-xs font-medium px-3 py-2 transition"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {isGeneratingRecipes ? "Thinking..." : "Rescue Meals"}
                  </button>
                </div>

                {recipes.length > 0 && (
                  <div className="space-y-2.5 pt-2 border-t border-amber-200">
                    {recipes.map((recipe, idx) => (
                      <div
                        key={`${recipe.title}-${idx}`}
                        className="rounded-xl bg-white border border-stone-200 p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-sm font-semibold text-stone-900">{recipe.title}</h3>
                          <span className="text-[11px] font-medium text-stone-500">
                            ~{recipe.prepMinutes} min
                          </span>
                        </div>
                        {recipe.usedIngredients.length > 0 && (
                          <p className="text-[11px] text-emerald-800 font-medium">
                            Uses: {recipe.usedIngredients.join(", ")}
                          </p>
                        )}
                        <ol className="list-decimal list-inside space-y-1 text-xs text-stone-700">
                          {recipe.steps.map((step, stepIdx) => (
                            <li key={stepIdx}>{step}</li>
                          ))}
                        </ol>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {filteredItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-stone-300 p-8 text-center space-y-2">
                  <p className="text-sm font-medium text-stone-700">No items here yet</p>
                  <p className="text-xs text-stone-500">
                    Switch to Add / Scan to snap a receipt or speak your groceries.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredItems.map((item) => {
                    const isGhost =
                      item.category === "Pantry" &&
                      nowMs - item.lastUsedAt > GHOST_THRESHOLD_MS;
                    const isExpiringSoon = item.daysRemaining <= 3;

                    return (
                      <div
                        key={item.id}
                        className="rounded-2xl border border-stone-200 bg-white p-3.5 space-y-2.5 shadow-2xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h3 className="font-semibold text-sm">{item.name}</h3>
                              <span className="rounded-md bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-700">
                                {item.category}
                              </span>
                              {item.isOpened && (
                                <span className="rounded-md bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-medium text-blue-800">
                                  Opened
                                </span>
                              )}
                              {isExpiringSoon && (
                                <span className="rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                                  Use Soon
                                </span>
                              )}
                              {isGhost && (
                                <span className="rounded-md bg-purple-50 border border-purple-200 px-2 py-0.5 text-[11px] font-medium text-purple-800">
                                  Ghost Item
                                </span>
                              )}
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-stone-600">
                              <span className="flex items-center gap-1">
                                <Clock className="h-3.5 w-3.5" />
                                ~{item.daysRemaining}d left
                              </span>
                              <span>Freshness: {item.freshnessScore}/10</span>
                            </div>

                            {item.spatialHint && (
                              <p className="mt-1 flex items-center gap-1 text-xs text-stone-500">
                                <MapPin className="h-3.5 w-3.5 shrink-0" />
                                {item.spatialHint}
                              </p>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => handleDeleteItem(item.id)}
                            aria-label={`Remove ${item.name}`}
                            className="p-1.5 text-stone-400 hover:text-red-600 rounded-lg transition"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        {/* Action Controls */}
                        <div className="flex flex-wrap gap-2 pt-1 border-t border-stone-100 text-xs">
                          {!item.isOpened && (
                            <button
                              type="button"
                              onClick={() => handleMarkOpened(item.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-stone-100 hover:bg-stone-200 px-2.5 py-1.5 font-medium text-stone-800 transition"
                            >
                              <PackageOpen className="h-3.5 w-3.5" />
                              Mark Opened ({item.openedShelfLifeDays}d)
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isLoading}
                            onClick={() => triggerFreshnessCheck(item.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2.5 py-1.5 font-medium text-emerald-900 transition"
                          >
                            <Camera className="h-3.5 w-3.5" />
                            Check Freshness
                          </button>

                          <button
                            type="button"
                            onClick={() => handleUseItem(item.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-stone-50 hover:bg-stone-100 border border-stone-200 px-2.5 py-1.5 font-medium text-stone-700 transition"
                          >
                            Used Some
                          </button>

                          {item.category === "Pantry" && !isGhost && (
                            <button
                              type="button"
                              onClick={() => handleSimulateGhostAge(item.id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-purple-50 hover:bg-purple-100 border border-purple-200 px-2.5 py-1.5 font-medium text-purple-900 transition"
                            >
                              Simulate +60d
                            </button>
                          )}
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
