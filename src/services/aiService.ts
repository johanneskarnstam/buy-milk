import { GoogleGenerativeAI } from '@google/generative-ai';
import {
    Meal,
    AIModelOption,
    DEFAULT_GEMINI_MODEL,
    DEFAULT_GEMINI_MODELS,
    RecipeAiAnswer,
    RecipeAiMessage,
} from '../types';
import { fetchRecipeImageWithFallback } from './imageService';

// Initierar API:et med nyckeln från miljövariabler
// Använder VITE_GEMINI_KEY med fallback till VITE_GEMINI_API_KEY
const apiKey = import.meta.env.VITE_GEMINI_KEY || import.meta.env.VITE_GEMINI_API_KEY || '';

const genAI = new GoogleGenerativeAI(apiKey);

export interface GeneratedRecipe {
    name: string;
    description: string;
    servings: number;
    tags: string[];
    ingredients: { text: string; amount: string }[];
    instructions: string[];
    imageUrl?: string;
}

const SYSTEM_INSTRUCTION =
    'Du är en erfaren kock och receptskribent. Ta hänsyn till alla detaljer i användarens prompt. ' +
    'Svara ALLTID med ett strikt JSON-objekt med exakt dessa fält: ' +
    '{ "name": string, "description": string, "servings": number, "tags": string[], ' +
    '"ingredients": { "text": string, "amount": string }[], "instructions": string[] }. ' +
    'Ge inga förklaringar, kommentarer eller annan text utanför JSON-objektet.';

const RECIPE_HELP_SYSTEM_INSTRUCTION =
    'Du är en hjälpsam receptassistent. Svara kort och konkret på användarens fråga utifrån receptkontexten. ' +
    'Svara som vanlig text, inte som JSON. Svara på svenska om användaren skriver på svenska. ' +
    'Hitta inte på ingredienser eller instruktioner som inte finns i kontexten. ' +
    'Markera tydligt när något är ett förslag eller en uppskattning. ' +
    'Ge inte garantier om allergier, medicinska frågor eller livsmedelssäkerhet.';

/**
 * Extraherar JSON-sträng från ett API-svar som eventuellt är inlindat i
 * ett markdown-kodblock (```json ... ```).
 */
function extractJson(responseText: string): string {
    const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    return jsonMatch ? jsonMatch[1].trim() : responseText.trim();
}

/**
 * Validerar att ett parsad objekt uppfyller GeneratedRecipe-strukturen.
 */
function validateRecipe(data: unknown): data is GeneratedRecipe {
    if (!data || typeof data !== 'object') return false;
    const d = data as Record<string, unknown>;
    return (
        typeof d.name === 'string' &&
        typeof d.description === 'string' &&
        typeof d.servings === 'number' &&
        Array.isArray(d.tags) &&
        Array.isArray(d.ingredients) &&
        Array.isArray(d.instructions)
    );
}

/**
 * Omvandlar ett API-fel till ett användarvänligt felmeddelande på svenska.
 */
/**
 * Avgör om ett fel är av typen som kan lösas genom att byta till en fallback-modell
 * (t.ex. 503 Service Unavailable, high demand, kapacitetsproblem).
 */
export function isRetryableError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const raw = error.message.toLowerCase();
    return (
        raw.includes('503') ||
        raw.includes('high demand') ||
        raw.includes('capacity') ||
        raw.includes('unavailable') ||
        raw.includes('overloaded') ||
        raw.includes('service_unavailable')
    );
}

export function toUserFriendlyError(error: unknown, suggestedModel?: AIModelOption): string {
    const suggestionText = suggestedModel
        ? ` Förslag: Prova att byta till ${suggestedModel.name} i Inställningar.`
        : '';

    let message = `Kunde inte generera recept. Kontrollera din prompt eller försök igen senare.${suggestionText}`;

    if (!(error instanceof Error)) return message;

    const raw = error.message.toLowerCase();

    if (raw.includes('api key not valid') || raw.includes('api_key_invalid')) {
        message = 'Ogiltig API-nyckel för AI-tjänsten. Vänligen kontrollera dina inställningar.';
    } else if (raw.includes('fetch failed') || raw.includes('network error') || raw.includes('failed to fetch')) {
        message = `Nätverksfel: Kunde inte ansluta till AI-tjänsten. Kontrollera din internetanslutning.${suggestionText}`;
    } else if (raw.includes('503') || raw.includes('high demand') || raw.includes('unavailable') || raw.includes('overloaded') || raw.includes('capacity')) {
        message = `AI-modellen är tillfälligt överbelastad. Vänligen vänta en stund och försök igen.${suggestionText}`;
    } else if (raw.includes('429') || raw.includes('quota') || raw.includes('too many requests')) {
        message = `Servern är överbelastad just nu. Vänligen vänta en liten stund och försök igen.${suggestionText}`;
    } else if (raw.includes('safety') || raw.includes('blocked')) {
        message = 'Din förfrågan blockerades av säkerhetsskäl. Försök att formulera om texten.';
    } else if (raw.includes('invalid response format') || raw.includes('json')) {
        message = `AI:n returnerade ett format vi inte kunde förstå. Vänligen försök med en annan beskrivning.${suggestionText}`;
    } else if (error.message.length < 100) {
        message = error.message.replace(/\[GoogleGenerativeAI Error\]:\s*/i, '') + (suggestionText ? `.${suggestionText}` : '');
    }

    return message;
}

export const AI_MODEL_STORAGE_KEY = 'buy-milk_ai_model';
export const AI_MODELS_CACHE_KEY = 'buy-milk_gemini_models_cache';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 timmar

export const FALLBACK_MODEL = 'gemini-2.5-flash';

/**
 * Sparar vald modell-ID till localStorage.
 */
export function setActiveModelId(modelId: string): void {
    try {
        if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.setItem(AI_MODEL_STORAGE_KEY, modelId);
        }
    } catch {
        // Ignorera fel om localStorage inte är tillgängligt
    }
}

/**
 * Returnerar det aktiva modell-ID:t baserat på följande prioritetsordning:
 * 1. Vald modell i localStorage (användarens manuella val)
 * 2. Miljövariabel VITE_GEMINI_MODEL
 * 3. Standardmodell (DEFAULT_GEMINI_MODEL = gemini-2.5-flash)
 */
export function getActiveModelId(): string {
    try {
        if (typeof window !== 'undefined' && window.localStorage) {
            const stored = window.localStorage.getItem(AI_MODEL_STORAGE_KEY);
            if (stored && stored.trim()) {
                return stored.trim();
            }
            const legacyStored = window.localStorage.getItem('foodhero_ai_model');
            if (legacyStored && legacyStored.trim()) {
                window.localStorage.setItem(AI_MODEL_STORAGE_KEY, legacyStored.trim());
                return legacyStored.trim();
            }
        }
    } catch {
        // Ignorera fel om localStorage inte är tillgängligt
    }
    return import.meta.env.VITE_GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
}

/**
 * Returnerar ett förslag på en alternativ modell att använda
 * om den aktiva modellen inte svarar eller misslyckas med anropet.
 */
export function getSuggestedAlternativeModel(currentModelId?: string): AIModelOption {
    const currentId = (currentModelId || getActiveModelId()).toLowerCase();

    let available: AIModelOption[] = DEFAULT_GEMINI_MODELS;
    try {
        if (typeof window !== 'undefined' && window.localStorage) {
            const cachedStr = window.localStorage.getItem(AI_MODELS_CACHE_KEY);
            if (cachedStr) {
                const parsed = JSON.parse(cachedStr);
                if (Array.isArray(parsed.models) && parsed.models.length > 0) {
                    available = parsed.models;
                }
            }
        }
    } catch {
        // Faller tillbaka på DEFAULT_GEMINI_MODELS
    }

    const candidates = available.filter(m => m.id.toLowerCase() !== currentId);
    if (candidates.length === 0) {
        return DEFAULT_GEMINI_MODELS.find(m => m.id.toLowerCase() !== currentId) || DEFAULT_GEMINI_MODELS[0];
    }

    const sorted = [...candidates].sort((a, b) => {
        const scoreA = a.performanceIndex ?? calculatePerformanceIndex(a.id);
        const scoreB = b.performanceIndex ?? calculatePerformanceIndex(b.id);
        if (scoreA !== scoreB) {
            return scoreB - scoreA;
        }
        return calculateModelScore(b.id) - calculateModelScore(a.id);
    });

    return sorted[0];
}

interface GeminiApiModel {
    name: string;
    displayName?: string;
    description?: string;
    supportedGenerationMethods?: string[];
}

interface GeminiListModelsResponse {
    models?: GeminiApiModel[];
}

interface CachedModels {
    timestamp: number;
    models: AIModelOption[];
}

/**
 * Nyckelord för modeller som ska exkluderas från listan (t.ex. bild-, ljud-,
 * robotik-, embeddings- och icke-receptmodeller som Nano Banana).
 */
export const EXCLUDED_MODEL_KEYWORDS = [
    'embedding',
    'aqa',
    'image',
    'banana',
    'imagen',
    'tts',
    'audio',
    'transcribe',
    'robotics',
    'computer-use',
    'customtools',
    'vision',
];

/**
 * Beräknar en poäng för en Gemini-modell för att rangordna dem med den bästa/mest lämpliga
 * längst upp i fallande skala.
 */
export function calculateModelScore(id: string): number {
    const cleanId = id.toLowerCase();
    let score = 0;

    // 1. Extrahera version: t.ex. 3.8 -> 3800, 2.5 -> 2500
    const vMatch = cleanId.match(/(\d+)(?:\.(\d+))?/);
    if (vMatch) {
        const major = parseInt(vMatch[1], 10);
        const minor = vMatch[2] ? parseInt(vMatch[2], 10) : 0;
        score += major * 1000 + minor * 100;
    } else if (cleanId.includes('latest')) {
        score += 3650;
    }

    // 2. Tier-poäng: Flash är optimal för snabb receptgenerering och JSON-struktur, Pro för resonemang
    if (cleanId.includes('flash') && !cleanId.includes('lite')) {
        score += 90;
    } else if (cleanId.includes('pro')) {
        score += 85;
    } else if (cleanId.includes('lite')) {
        score += 25;
    }

    // 3. Avdrag för tidiga preview-versioner gentemot stabila releaser
    if (cleanId.includes('preview')) {
        score -= 15;
    }

    return score;
}

/**
 * Beräknar ett normaliserat prestandaindex på skalan 1.0–10.0 för en Gemini-modell
 * för att ge användaren ett begripligt kapacitetsbetyg.
 */
export function calculatePerformanceIndex(id: string): number {
    const cleanId = id.toLowerCase();

    if (cleanId.includes('3.8-flash')) return 9.8;
    if (cleanId.includes('3.7-flash')) return 9.6;
    if (cleanId === 'gemini-flash-latest') return 9.5;
    if (cleanId.includes('3.6-flash')) return 9.4;
    if (cleanId === 'gemini-pro-latest') return 9.3;
    if (cleanId === 'gemini-flash-lite-latest') return 9.0;
    if (cleanId.includes('3.5-flash') && !cleanId.includes('lite')) return 8.9;
    if (cleanId.includes('3.1-pro')) return 8.7;
    if (cleanId.includes('3.5-flash-lite')) return 8.6;
    if (cleanId.includes('3.1-flash-lite')) return 8.4;
    if (cleanId.includes('3-flash')) return 8.3;
    if (cleanId.includes('2.5-pro')) return 8.2;
    if (cleanId.includes('2.5-flash') && !cleanId.includes('lite')) return 8.0;
    if (cleanId.includes('2.5-flash-lite')) return 7.6;
    if (cleanId.includes('omni-1.1')) return 7.4;
    if (cleanId.includes('omni')) return 7.2;

    const score = calculateModelScore(id);
    const normalized = 6.0 + ((score - 1000) / 2900) * 3.8;
    return Math.round(Math.min(9.9, Math.max(5.0, normalized)) * 10) / 10;
}

export interface ModelDescriptionInfo {
    name: string;
    description: string;
    badge?: string;
    performanceIndex: number;
}

/**
 * Returnerar en koncis sammanfattning av vad en modell är särskilt bra på,
 * inklusive en passande badge/etikett och dess prestandaindex.
 */
export function getModelMetadata(cleanId: string, displayName?: string): ModelDescriptionInfo {
    const lower = cleanId.toLowerCase();
    const formattedName = displayName || cleanId;
    const performanceIndex = calculatePerformanceIndex(cleanId);

    let badge: string | undefined;
    let description: string;

    if (lower.includes('3.8-flash')) {
        badge = 'Toppval';
        description = 'Googles senaste flaggskepp. Blixtsnabb med överlägsen förmåga för kreativa recept och precisa mått.';
    } else if (lower.includes('3.7-flash')) {
        badge = 'Snabb & modern';
        description = 'Mycket snabb och modern modell med hög precision för vardagsmat och anpassade instruktioner.';
    } else if (lower.includes('3.6-flash')) {
        badge = 'Snabb & modern';
        description = 'Modern och högpresterande modell optimerad för snabbhet och strukturerad data.';
    } else if (lower === 'gemini-flash-latest') {
        badge = 'Auto-uppdaterad';
        description = 'Pekar alltid automatiskt på Googles senaste stabila Flash-modell för snabb receptgenerering.';
    } else if (lower === 'gemini-pro-latest') {
        badge = 'Resonemang';
        description = 'Pekar alltid på Googles senaste stabila Pro-modell för djupgående analys och receptstöd.';
    } else if (lower.includes('3.1-pro') || lower.includes('3-pro')) {
        badge = 'Resonemang';
        description = 'Avancerat resonemang och hög detaljrikedom för komplexa menyer och precisa näringsberäkningar.';
    } else if (lower.includes('2.5-pro') || lower.includes('pro')) {
        badge = 'Resonemang';
        description = 'Hög resonemangsförmåga för detaljerade recept, ingredienssubstitution och svåra tekniker.';
    } else if (lower.includes('3.5-flash')) {
        badge = 'Snabb';
        description = 'Stabil och snabb modell med bra balans mellan svarstid och receptkvalitet.';
    } else if (lower.includes('2.5-flash') && !lower.includes('lite')) {
        badge = 'Stabil';
        description = 'Beprövad standardmodell med jämn och pålitlig leverans av vardagsrecept.';
    } else if (lower.includes('lite')) {
        badge = 'Lättvikt';
        description = 'Ultrasnabb och resurssnål modell optimerad för korta svar och snabba idéer.';
    } else if (lower.includes('omni')) {
        badge = 'Multimodal';
        description = 'Mångsidig och snabb modell med bred förståelse för mångfacetterade uppgifter.';
    } else if (lower.includes('preview')) {
        badge = 'Förhandsvisning';
        description = 'Tidig förhandsversion av kommande modellgeneration från Google.';
    } else {
        badge = lower.includes('flash') ? 'Snabb' : undefined;
        description = 'Google Gemini-modell för text- och receptgenerering.';
    }

    return {
        name: formattedName,
        badge,
        performanceIndex,
        description,
    };
}

/**
 * Hämtar tillgängliga Gemini-modeller via Googles REST API och filtrerar
 * fram de som stöder generateContent. Faller tillbaka på standardmodeller
 * om API-nyckel saknas, nätverket är offline eller fel uppstår.
 */
export async function fetchAvailableGeminiModels(forceRefresh = false): Promise<AIModelOption[]> {
    // 1. Kontrollera cache om inte tvingad omläsning
    if (!forceRefresh) {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                const cachedStr = window.localStorage.getItem(AI_MODELS_CACHE_KEY);
                if (cachedStr) {
                    const parsed: CachedModels = JSON.parse(cachedStr);
                    if (parsed.timestamp && Array.isArray(parsed.models) && parsed.models.length > 0) {
                        const isFresh = Date.now() - parsed.timestamp < CACHE_TTL_MS;
                        if (isFresh) {
                            const cleanedCached = parsed.models
                                .filter(m => !EXCLUDED_MODEL_KEYWORDS.some(kw => m.id.toLowerCase().includes(kw)))
                                .map(m => {
                                    const meta = getModelMetadata(m.id, m.name);
                                    return {
                                        ...m,
                                        badge: m.badge || meta.badge,
                                        performanceIndex: m.performanceIndex || meta.performanceIndex,
                                        description: (m.description && m.description !== m.name && m.description !== m.id && !m.description.toLowerCase().includes('google gemini ai'))
                                            ? m.description
                                            : meta.description,
                                    };
                                });
                            if (cleanedCached.length > 0) {
                                cleanedCached.sort((a, b) => {
                                    const scoreA = a.performanceIndex ?? calculatePerformanceIndex(a.id);
                                    const scoreB = b.performanceIndex ?? calculatePerformanceIndex(b.id);
                                    if (scoreA !== scoreB) {
                                        return scoreB - scoreA;
                                    }
                                    return calculateModelScore(b.id) - calculateModelScore(a.id);
                                });
                                return cleanedCached;
                            }
                        }
                    }
                }
            }
        } catch {
            // Fortsätt till API-anrop vid cache-läsningsfel
        }
    }

    if (!apiKey) {
        return DEFAULT_GEMINI_MODELS;
    }

    try {
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`
        );

        if (!response.ok) {
            console.warn(`Gemini API svarade med status ${response.status} vid hämtning av modeller.`);
            return DEFAULT_GEMINI_MODELS;
        }

        const data: GeminiListModelsResponse = await response.json();
        if (!data.models || !Array.isArray(data.models)) {
            return DEFAULT_GEMINI_MODELS;
        }

        const filteredModels: AIModelOption[] = data.models
            .filter(m => {
                const hasGenerateContent = m.supportedGenerationMethods?.includes('generateContent');
                const rawName = m.name.toLowerCase();
                const displayName = (m.displayName || '').toLowerCase();
                const isGemini = rawName.includes('gemini');
                const isExcluded = EXCLUDED_MODEL_KEYWORDS.some(
                    kw => rawName.includes(kw) || displayName.includes(kw)
                );
                return hasGenerateContent && isGemini && !isExcluded;
            })
            .map(m => {
                const cleanId = m.name.replace(/^models\//, '');
                const metadata = getModelMetadata(cleanId, m.displayName);
                return {
                    id: cleanId,
                    name: metadata.name,
                    description: metadata.description,
                    badge: metadata.badge,
                    performanceIndex: metadata.performanceIndex,
                    isOnline: true,
                };
            });

        if (filteredModels.length === 0) {
            return DEFAULT_GEMINI_MODELS;
        }

        // Sortera: Bäst längst upp i fallande skala baserat på prestandaindex och poäng
        filteredModels.sort((a, b) => {
            const scoreA = a.performanceIndex ?? calculatePerformanceIndex(a.id);
            const scoreB = b.performanceIndex ?? calculatePerformanceIndex(b.id);
            if (scoreA !== scoreB) {
                return scoreB - scoreA;
            }
            return calculateModelScore(b.id) - calculateModelScore(a.id);
        });

        // Spara i cache
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                const cachePayload: CachedModels = {
                    timestamp: Date.now(),
                    models: filteredModels,
                };
                window.localStorage.setItem(AI_MODELS_CACHE_KEY, JSON.stringify(cachePayload));
            }
        } catch {
            // Ignorera lagringsfel
        }

        return filteredModels;
    } catch (error) {
        console.warn('Kunde inte hämta dynamiska modeller från Gemini API, använder förvalda modeller:', error);
        return DEFAULT_GEMINI_MODELS;
    }
}

/**
 * Hämtar och returnerar en konfigurerad Gemini-modell.
 */
function getModel(modelName?: string, systemInstruction = SYSTEM_INSTRUCTION) {
    const name = modelName || getActiveModelId();
    return genAI.getGenerativeModel({ model: name, systemInstruction });
}

/**
 * Anropar Gemini med automatisk fallback till alternativ modell vid retryable-fel.
 * Försöker först med primärmodellen, och om felet är av retryable-typ (503, high demand, etc.)
 * görs ett nytt försök med fallback-modellen.
 */
async function callWithFallback(prompt: string): Promise<GeneratedRecipe> {
    try {
        const model = getModel();
        const result = await model.generateContent(prompt);
        const responseText = result.response.text();
        const jsonString = extractJson(responseText);
        const data: unknown = JSON.parse(jsonString);

        if (!validateRecipe(data)) {
            throw new Error('Invalid response format from AI.');
        }

        return data;
    } catch (primaryError) {
        if (isRetryableError(primaryError)) {
            const activeModel = getActiveModelId();
            console.warn(`Primärmodell (${activeModel}) gav retryable-fel, försöker med fallback (${FALLBACK_MODEL})...`);
            const fallbackModel = getModel(FALLBACK_MODEL);
            const result = await fallbackModel.generateContent(prompt);
            const responseText = result.response.text();
            const jsonString = extractJson(responseText);
            const data: unknown = JSON.parse(jsonString);

            if (!validateRecipe(data)) {
                throw new Error('Invalid response format from AI.');
            }

            return data;
        }
        throw primaryError;
    }
}

async function callTextWithFallback(prompt: string): Promise<string> {
    try {
        const model = getModel(undefined, RECIPE_HELP_SYSTEM_INSTRUCTION);
        const result = await model.generateContent(prompt);
        return result.response.text().trim();
    } catch (primaryError) {
        if (isRetryableError(primaryError)) {
            const activeModel = getActiveModelId();
            console.warn(`Primärmodell (${activeModel}) gav retryable-fel, försöker med fallback (${FALLBACK_MODEL})...`);
            const fallbackModel = getModel(FALLBACK_MODEL, RECIPE_HELP_SYSTEM_INSTRUCTION);
            const result = await fallbackModel.generateContent(prompt);
            return result.response.text().trim();
        }
        throw primaryError;
    }
}

function buildRecipeHelpPrompt(
    question: string,
    meal: Partial<Meal>,
    history: RecipeAiMessage[]
): string {
    const contextParts: string[] = [];
    if (meal.name) contextParts.push(`Receptets namn: ${meal.name}`);
    if (meal.description) contextParts.push(`Beskrivning: ${meal.description}`);
    if (meal.servings) contextParts.push(`Antal portioner: ${meal.servings}`);
    if (meal.ingredients?.length) {
        const ingredients = meal.ingredients
            .map(ingredient => `${ingredient.amount ? `${ingredient.amount} ` : ''}${ingredient.text}`)
            .join(', ');
        contextParts.push(`Ingredienser: ${ingredients}`);
    }
    if (meal.instructions?.length) {
        contextParts.push(`Instruktioner:\n${meal.instructions.map((step, index) => `${index + 1}. ${step}`).join('\n')}`);
    }

    const recentHistory = history
        .slice(-6)
        .map(message => `${message.role === 'user' ? 'Användare' : 'Assistent'}: ${message.content}`)
        .join('\n');

    return [
        'RECEPTKONTEXT:',
        contextParts.join('\n'),
        recentHistory ? `TIDIGARE KONVERSATION:\n${recentHistory}` : '',
        `AKTUELL FRÅGA:\n${question.trim()}`,
    ].filter(Boolean).join('\n\n');
}

/**
 * Svarar på en fråga om ett befintligt recept utan att ändra receptet.
 */
export const askAboutRecipe = async (
    question: string,
    meal: Partial<Meal>,
    history: RecipeAiMessage[] = []
): Promise<RecipeAiAnswer> => {
    const normalizedQuestion = question.trim();
    if (!normalizedQuestion) {
        throw new Error('Frågan får inte vara tom.');
    }
    if (!apiKey) {
        throw new Error('Ingen API-nyckel hittades. Vänligen lägg till VITE_GEMINI_KEY i din .env-fil.');
    }

    try {
        const text = await callTextWithFallback(buildRecipeHelpPrompt(normalizedQuestion, meal, history));
        if (!text) {
            throw new Error('AI:n returnerade ett tomt svar.');
        }
        return { text };
    } catch (error) {
        console.error('Error asking AI about recipe:', error);
        const suggested = getSuggestedAlternativeModel();
        throw new Error(toUserFriendlyError(error, suggested));
    }
};

/**
 * Genererar ett komplett recept baserat på en fri textprompt.
 * Returnerar ett GeneratedRecipe-objekt med namn, beskrivning, portioner,
 * taggar, ingredienser, instruktioner och en bild-URL.
 *
 * @throws Error med användarvänligt felmeddelande om anropet misslyckas.
 */
export const generateRecipe = async (prompt: string): Promise<GeneratedRecipe> => {
    if (!apiKey) {
        throw new Error('Ingen API-nyckel hittades. Vänligen lägg till VITE_GEMINI_KEY i din .env-fil.');
    }

    try {
        const recipe = await callWithFallback(prompt);

        // Hämtar en bild baserat på receptnamnet
        let imageUrl: string | undefined;
        try {
            const image = await fetchRecipeImageWithFallback(recipe.name);
            if (image) {
                imageUrl = image;
            }
        } catch (imageError) {
            console.warn('Kunde inte hämta bild för recept:', imageError);
            // Ignorera fel vid bildhämtning - receptet returneras ändå
        }

        return { ...recipe, imageUrl };
    } catch (error) {
        console.error('Error generating recipe with AI:', error);
        const suggested = getSuggestedAlternativeModel();
        throw new Error(toUserFriendlyError(error, suggested));
    }
};

/**
 * Berikar en befintlig måltid som saknar ingredienser eller instruktioner
 * genom att be Gemini fylla i saknad data baserat på måltidsobjektets kontext.
 * Skickar befintliga fält (namn, beskrivning, taggar, portioner) som kontext
 * till modellen. Hämtar också en bild om måltiden saknar imageUrl.
 *
 * @throws Error med användarvänligt felmeddelande om anropet misslyckas.
 */
export const enrichMeal = async (meal: Partial<Meal>): Promise<GeneratedRecipe> => {
    if (!apiKey) {
        throw new Error('Ingen API-nyckel hittades. Vänligen lägg till VITE_GEMINI_KEY i din .env-fil.');
    }

    const contextParts: string[] = [];
    if (meal.name) contextParts.push(`Maträttens namn: "${meal.name}"`);
    if (meal.description) contextParts.push(`Beskrivning: "${meal.description}"`);
    if (meal.servings) contextParts.push(`Antal portioner: ${meal.servings}`);
    if (meal.tags?.length) contextParts.push(`Taggar: ${meal.tags.join(', ')}`);
    if (meal.ingredients?.length) {
        const ingList = meal.ingredients.map(i => `${i.amount ? i.amount + ' ' : ''}${i.text}`).join(', ');
        contextParts.push(`Befintliga ingredienser: ${ingList}`);
    }
    if (meal.instructions?.length) {
        contextParts.push(`Befintliga instruktioner: ${meal.instructions.join(' | ')}`);
    }

    const prompt =
        `Fyll i ett komplett recept baserat på följande information:\n${contextParts.join('\n')}\n\n` +
        'Ge tillbaka ett fullständigt recept med alla fält ifyllda. ' +
        'Behåll befintliga värden om de redan är korrekta, komplettera det som saknas.';

    try {
        const enrichedRecipe = await callWithFallback(prompt);

        // Hämtar en bild om måltiden saknar imageUrl
        let imageUrl: string | undefined = meal.imageUrl;
        if (!imageUrl) {
            try {
                const image = await fetchRecipeImageWithFallback(enrichedRecipe.name);
                if (image) {
                    imageUrl = image;
                }
            } catch (imageError) {
                console.warn('Kunde inte hämta bild för berikad måltid:', imageError);
                // Ignorera fel vid bildhämtning - receptet returneras ändå
            }
        }

        return { ...enrichedRecipe, imageUrl };
    } catch (error) {
        console.error('Error enriching meal with AI:', error);
        const suggested = getSuggestedAlternativeModel();
        throw new Error(toUserFriendlyError(error, suggested));
    }
};
