import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isRetryableError, FALLBACK_MODEL } from './aiService';

// Mocka imageService
vi.mock('./imageService', () => ({
  fetchRecipeImageWithFallback: vi.fn(),
}));

// Hämta den mockade funktionen
import { fetchRecipeImageWithFallback } from './imageService';
const mockFetchRecipeImageWithFallback = fetchRecipeImageWithFallback as jest.Mock;

const mockGenerateContent = vi.fn();
const mockGetGenerativeModel = vi.fn().mockImplementation(() => ({
    generateContent: mockGenerateContent,
}));

vi.mock('@google/generative-ai', () => {
    return {
        GoogleGenerativeAI: class {
            getGenerativeModel(args: unknown) {
                return mockGetGenerativeModel(args);
            }
        },
    };
});

// Hjälpfunktion för att bygga ett giltigt GeneratedRecipe-svar
function makeRecipePayload(overrides: Record<string, unknown> = {}) {
    return {
        name: 'Laxpasta',
        description: 'En krämig och god laxpasta.',
        servings: 4,
        tags: ['Snabbt', 'Fisk'],
        ingredients: [
            { text: 'Lax', amount: '400g' },
            { text: 'Pasta', amount: '300g' },
        ],
        instructions: ['Koka pasta.', 'Stek lax.', 'Blanda ihop.'],
        ...overrides,
    };
}

describe('isRetryableError', () => {
    it('identifierar fel som kan åtgärdas med fallback-modell', () => {
        expect(isRetryableError(new Error('503 Service Unavailable'))).toBe(true);
        expect(isRetryableError(new Error('The model is experiencing high demand'))).toBe(true);
        expect(isRetryableError(new Error('Capacity exceeded for model'))).toBe(true);
        expect(isRetryableError(new Error('Model temporarily unavailable'))).toBe(true);
        expect(isRetryableError(new Error('Server overloaded'))).toBe(true);
        expect(isRetryableError(new Error('service_unavailable error'))).toBe(true);
    });

    it('returnerar false för icke-retryable fel och icke-Error typer', () => {
        expect(isRetryableError(new Error('401 Unauthorized'))).toBe(false);
        expect(isRetryableError(new Error('api key not valid'))).toBe(false);
        expect(isRetryableError(new Error('content blocked by safety filters'))).toBe(false);
        expect(isRetryableError(null)).toBe(false);
        expect(isRetryableError('string error')).toBe(false);
        expect(isRetryableError({ message: '503' })).toBe(false);
    });
});

describe('aiService - generateRecipe', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.resetModules();
    });

    it('kastar ett användarvänligt fel när ingen API-nyckel finns', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', '');
        vi.stubEnv('VITE_GEMINI_API_KEY', '');

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('laxpasta')).rejects.toThrow(/API-nyckel/);
    });

    it('returnerar GeneratedRecipe vid lyckat API-svar', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload();
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        const { generateRecipe } = await import('./aiService');
        const result = await generateRecipe('laxpasta för 4 personer');

        expect(result.name).toBe('Laxpasta');
        expect(result.servings).toBe(4);
        expect(result.ingredients).toHaveLength(2);
        expect(result.instructions).toHaveLength(3);
    });

    it('parsar JSON inlindad i markdown-kodblock', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload();
        const markdownWrapped = '```json\n' + JSON.stringify(payload) + '\n```';
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => markdownWrapped },
        });

        const { generateRecipe } = await import('./aiService');
        const result = await generateRecipe('laxpasta');

        expect(result.name).toBe('Laxpasta');
        expect(result.tags).toEqual(['Snabbt', 'Fisk']);
    });

    it('kastar användarvänligt fel vid nätverksfel (fetch failed)', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        mockGenerateContent.mockRejectedValueOnce(new Error('fetch failed'));

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow(/Nätverksfel/);
    });

    it('kastar användarvänligt fel vid rate-limit / quota exceeded', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        mockGenerateContent.mockRejectedValueOnce(new Error('429 quota exceeded'));

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow(/överbelastad/);
    });

    it('kastar användarvänligt fel vid ogiltig API-nyckel', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'bad-key');

        mockGenerateContent.mockRejectedValueOnce(new Error('api key not valid'));

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow(/Ogiltig API-nyckel/);
    });

    it('kastar användarvänligt fel när innehållet blockeras av säkerhetsskäl', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-key');

        mockGenerateContent.mockRejectedValueOnce(new Error('content blocked by safety filters'));

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow(/blockerades/);
    });

    it('kastar användarvänligt fel när JSON-svaret saknar obligatoriska fält', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        // Saknar ingredients och instructions
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify({ name: 'Oops', description: 'Saknar fält', servings: 2 }) },
        });

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow(/format/i);
    });

    it('lägger till imageUrl när en bild hittas', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload();
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        // Mocka bildhämtning
        mockFetchRecipeImageWithFallback.mockResolvedValueOnce('https://example.com/image.jpg');

        const { generateRecipe } = await import('./aiService');
        const result = await generateRecipe('laxpasta');

        expect(result.imageUrl).toBe('https://example.com/image.jpg');
        expect(mockFetchRecipeImageWithFallback).toHaveBeenCalledWith('Laxpasta');
    });

    it('sätter imageUrl till undefined när ingen bild hittas', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload();
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        // Mocka bildhämtning som returnerar null
        mockFetchRecipeImageWithFallback.mockResolvedValueOnce(null);

        const { generateRecipe } = await import('./aiService');
        const result = await generateRecipe('laxpasta');

        expect(result.imageUrl).toBeUndefined();
        expect(mockFetchRecipeImageWithFallback).toHaveBeenCalledWith('Laxpasta');
    });

    it('hanterar fel vid bildhämtning och returnerar ändå receptet', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload();
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        // Mocka bildhämtning som kastar fel
        mockFetchRecipeImageWithFallback.mockRejectedValueOnce(new Error('API-fel'));

        const { generateRecipe } = await import('./aiService');
        const result = await generateRecipe('laxpasta');

        expect(result.imageUrl).toBeUndefined();
        expect(result.name).toBe('Laxpasta');
    });

    it('kastar användarvänligt fel vid ogiltigt JSON', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => 'detta är inte json' },
        });

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow();
    });

    it('gör automatisk fallback till FALLBACK_MODEL när primärmodell ger 503 / high demand', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        // Första anropet (primärmodell) kastar 503 high demand
        mockGenerateContent.mockRejectedValueOnce(
            new Error('[GoogleGenerativeAI Error]: 503 Service Unavailable: The model is experiencing high demand')
        );

        // Andra anropet (fallbackmodell) lyckas
        const fallbackPayload = makeRecipePayload({ name: 'Fallback Kycklinggryta' });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(fallbackPayload) },
        });

        const { generateRecipe } = await import('./aiService');
        const result = await generateRecipe('kycklinggryta');

        expect(result.name).toBe('Fallback Kycklinggryta');
        expect(mockGenerateContent).toHaveBeenCalledTimes(2);

        // Verifiera att fallback-modellen anropades i andra försöket
        expect(mockGetGenerativeModel).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: FALLBACK_MODEL })
        );
    });

    it('kastar användarvänligt fel om även fallback-modellen kastar fel', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        // Primärmodell ger 503
        mockGenerateContent.mockRejectedValueOnce(new Error('503 Service Unavailable'));
        // Fallbackmodell kastar också 503
        mockGenerateContent.mockRejectedValueOnce(new Error('503 Service Unavailable'));

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow(/AI-modellen är tillfälligt överbelastad/);
        expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    });

    it('försöker inte med fallback vid icke-retryable fel (t.ex. ogiltig prompt/format)', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        mockGenerateContent.mockRejectedValueOnce(new Error('api key not valid'));

        const { generateRecipe } = await import('./aiService');
        await expect(generateRecipe('test')).rejects.toThrow(/Ogiltig API-nyckel/);
        expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    });
});

describe('aiService - enrichMeal', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.resetModules();
    });

    it('kastar ett användarvänligt fel när ingen API-nyckel finns', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', '');
        vi.stubEnv('VITE_GEMINI_API_KEY', '');

        const { enrichMeal } = await import('./aiService');
        await expect(enrichMeal({ name: 'Köttbullar' })).rejects.toThrow(/API-nyckel/);
    });

    it('returnerar GeneratedRecipe vid lyckat API-svar med kontextdata', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload({
            name: 'Köttbullar med potatismos',
            description: 'Klassisk svensk husmanskost.',
            servings: 4,
            tags: ['Husman', 'Kött'],
        });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        const { enrichMeal } = await import('./aiService');
        const result = await enrichMeal({
            name: 'Köttbullar med potatismos',
            description: 'Klassisk husmanskost',
            servings: 4,
            tags: ['Husman'],
        });

        expect(result.name).toBe('Köttbullar med potatismos');
        expect(result.ingredients).toHaveLength(2);
        expect(result.instructions).toHaveLength(3);
    });

    it('fungerar med ett måltidsobjekt som bara har ett namn', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload({ name: 'Pannkakor' });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        const { enrichMeal } = await import('./aiService');
        const result = await enrichMeal({ name: 'Pannkakor' });

        expect(result.name).toBe('Pannkakor');
    });

    it('inkluderar befintliga ingredienser i promptkontexten', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const payload = makeRecipePayload();
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        const { enrichMeal } = await import('./aiService');
        await enrichMeal({
            name: 'Laxpasta',
            ingredients: [{ text: 'Lax', amount: '400g', checkIfExistAtHome: false }],
        });

        expect(mockGenerateContent).toHaveBeenCalledOnce();
        const calledPrompt = mockGenerateContent.mock.calls[0][0] as string;
        expect(calledPrompt).toContain('Lax');
    });

    it('gör fallback till FALLBACK_MODEL när primärmodell ger 503 under enrichMeal', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        mockGenerateContent.mockRejectedValueOnce(
            new Error('503 Service Unavailable: High demand')
        );
        const payload = makeRecipePayload({ name: 'Köttbullar' });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });

        const { enrichMeal } = await import('./aiService');
        const result = await enrichMeal({ name: 'Köttbullar' });

        expect(result.name).toBe('Köttbullar');
        expect(mockGenerateContent).toHaveBeenCalledTimes(2);
        expect(mockGetGenerativeModel).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: FALLBACK_MODEL })
        );
    });

    it('kastar användarvänligt fel vid nätverksfel', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        mockGenerateContent.mockRejectedValueOnce(new Error('network error'));

        const { enrichMeal } = await import('./aiService');
        await expect(enrichMeal({ name: 'Test' })).rejects.toThrow(/Nätverksfel/);
    });

    it('lägger till imageUrl när måltiden saknar imageUrl och en bild hittas', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');
        const payload = makeRecipePayload({ name: 'Köttbullar' });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });
        mockFetchRecipeImageWithFallback.mockResolvedValueOnce('https://example.com/koettbullar.jpg');
        const { enrichMeal } = await import('./aiService');
        const result = await enrichMeal({ name: 'Köttbullar' });
        expect(result.imageUrl).toBe('https://example.com/koettbullar.jpg');
        expect(mockFetchRecipeImageWithFallback).toHaveBeenCalledWith('Köttbullar');
    });

    it('behåller befintlig imageUrl och hämtar inte ny bild', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');
        const payload = makeRecipePayload({ name: 'Köttbullar' });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });
        const { enrichMeal } = await import('./aiService');
        const result = await enrichMeal({ name: 'Köttbullar', imageUrl: 'https://existing-image.jpg' });
        expect(result.imageUrl).toBe('https://existing-image.jpg');
        expect(mockFetchRecipeImageWithFallback).not.toHaveBeenCalled();
    });

    it('sätter imageUrl till undefined när ingen bild hittas', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');
        const payload = makeRecipePayload({ name: 'Köttbullar' });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });
        mockFetchRecipeImageWithFallback.mockResolvedValueOnce(null);
        const { enrichMeal } = await import('./aiService');
        const result = await enrichMeal({ name: 'Köttbullar' });
        expect(result.imageUrl).toBeUndefined();
        expect(mockFetchRecipeImageWithFallback).toHaveBeenCalledWith('Köttbullar');
    });

    it('hanterar fel vid bildhämtning och returnerar ändå receptet', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');
        const payload = makeRecipePayload({ name: 'Köttbullar' });
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => JSON.stringify(payload) },
        });
        mockFetchRecipeImageWithFallback.mockRejectedValueOnce(new Error('API-fel'));
        const { enrichMeal } = await import('./aiService');
        const result = await enrichMeal({ name: 'Köttbullar' });
        expect(result.imageUrl).toBeUndefined();
        expect(result.name).toBe('Köttbullar');
    });
});

describe('aiService - askAboutRecipe', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.resetModules();
        vi.unstubAllEnvs();
    });

    it('returnerar ett textsvar och skickar receptkontext samt tidigare meddelanden', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => 'Du kan använda crème fraîche i stället.' },
        });

        const { askAboutRecipe } = await import('./aiService');
        const result = await askAboutRecipe(
            'Vad kan jag använda i stället för grädde?',
            {
                name: 'Laxpasta',
                description: 'Krämig vardagspasta',
                servings: 4,
                ingredients: [
                    { text: 'Lax', amount: '400 g' },
                    { text: 'Grädde', amount: '2 dl' },
                ],
                instructions: ['Koka pastan.', 'Blanda ner grädden.'],
            },
            [{ role: 'user', content: 'Jag tål inte laktos.' }]
        );

        expect(result).toEqual({ text: 'Du kan använda crème fraîche i stället.' });
        expect(mockGenerateContent).toHaveBeenCalledOnce();
        const prompt = mockGenerateContent.mock.calls[0][0] as string;
        expect(prompt).toContain('Receptets namn: Laxpasta');
        expect(prompt).toContain('400 g Lax');
        expect(prompt).toContain('1. Koka pastan.');
        expect(prompt).toContain('Användare: Jag tål inte laktos.');
        expect(prompt).toContain('Vad kan jag använda i stället för grädde?');
        expect(mockGetGenerativeModel).toHaveBeenCalledWith(
            expect.objectContaining({
                systemInstruction: expect.stringContaining('Svara som vanlig text, inte som JSON.'),
            })
        );
    });

    it('avvisar tom fråga utan att anropa AI', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');

        const { askAboutRecipe } = await import('./aiService');
        await expect(askAboutRecipe('   ', { name: 'Laxpasta' })).rejects.toThrow(/Frågan får inte vara tom/);
        expect(mockGenerateContent).not.toHaveBeenCalled();
    });

    it('gör fallback till FALLBACK_MODEL vid retryable-fel', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'test-api-key');
        mockGenerateContent.mockRejectedValueOnce(new Error('503 Service Unavailable'));
        mockGenerateContent.mockResolvedValueOnce({
            response: { text: () => 'Använd extra buljong och smaka av.' },
        });

        const { askAboutRecipe } = await import('./aiService');
        const result = await askAboutRecipe('Hur räddar jag smaken?', { name: 'Soppa' });

        expect(result.text).toBe('Använd extra buljong och smaka av.');
        expect(mockGenerateContent).toHaveBeenCalledTimes(2);
        expect(mockGetGenerativeModel).toHaveBeenLastCalledWith(
            expect.objectContaining({ model: FALLBACK_MODEL })
        );
    });
});

describe('Model selection och dynamisk hämtning', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        vi.unstubAllEnvs();
    });

    it('getActiveModelId returnerar modell från localStorage om den finns', async () => {
        localStorage.setItem('buy-milk_ai_model', 'gemini-test-custom');
        const { getActiveModelId } = await import('./aiService');
        expect(getActiveModelId()).toBe('gemini-test-custom');
    });

    it('getActiveModelId faller tillbaka på VITE_GEMINI_MODEL om localStorage är tomt', async () => {
        vi.stubEnv('VITE_GEMINI_MODEL', 'gemini-env-model');
        const { getActiveModelId } = await import('./aiService');
        expect(getActiveModelId()).toBe('gemini-env-model');
    });

    it('getActiveModelId faller tillbaka på DEFAULT_GEMINI_MODEL om inget är satt', async () => {
        const { getActiveModelId } = await import('./aiService');
        const { DEFAULT_GEMINI_MODEL } = await import('../types');
        expect(getActiveModelId()).toBe(DEFAULT_GEMINI_MODEL);
    });

    it('fetchAvailableGeminiModels returnerar cachade modeller om cachen är giltig', async () => {
        const cachedPayload = {
            timestamp: Date.now(),
            models: [{ id: 'gemini-cached', name: 'Cached Gemini', description: 'Test' }],
        };
        localStorage.setItem('buy-milk_gemini_models_cache', JSON.stringify(cachedPayload));

        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const { fetchAvailableGeminiModels } = await import('./aiService');
        const models = await fetchAvailableGeminiModels(false);

        // Cache-modeller berikas dynamiskt med badge och performanceIndex
        expect(models).toHaveLength(1);
        expect(models[0].id).toBe('gemini-cached');
        expect(models[0].name).toBe('Cached Gemini');
        expect(models[0].description).toBe('Test');
        expect(models[0]).toHaveProperty('performanceIndex');
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
    });

    it('fetchAvailableGeminiModels anropar REST API och filtrerar generateContent-modeller', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'valid-api-key');
        const mockApiResponse = {
            models: [
                {
                    name: 'models/gemini-2.5-flash',
                    displayName: 'Gemini 2.5 Flash',
                    description: 'Snabb modell',
                    supportedGenerationMethods: ['generateContent'],
                },
                {
                    name: 'models/text-embedding-004',
                    displayName: 'Embedding',
                    description: 'Bara embedding',
                    supportedGenerationMethods: ['embedContent'],
                },
                {
                    name: 'models/gemini-2.5-pro',
                    displayName: 'Gemini 2.5 Pro',
                    description: 'Pro modell',
                    supportedGenerationMethods: ['generateContent'],
                },
            ],
        };

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: true,
            json: async () => mockApiResponse,
        } as Response);

        const { fetchAvailableGeminiModels } = await import('./aiService');
        const models = await fetchAvailableGeminiModels(true);

        expect(models).toHaveLength(2);
        expect(models.map(m => m.id)).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash']);
        expect(models[0].name).toBe('Gemini 2.5 Pro');
        expect(models[1].name).toBe('Gemini 2.5 Flash');
        expect(models[0].isOnline).toBe(true);

        fetchSpy.mockRestore();
    });

    it('fetchAvailableGeminiModels faller tillbaka på DEFAULT_GEMINI_MODELS vid API-fel', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'valid-api-key');
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network offline'));

        const { fetchAvailableGeminiModels } = await import('./aiService');
        const { DEFAULT_GEMINI_MODELS } = await import('../types');
        const models = await fetchAvailableGeminiModels(true);

        expect(models).toEqual(DEFAULT_GEMINI_MODELS);
        fetchSpy.mockRestore();
    });

    it('exkluderar bildmodeller som nano-banana, tts och robotik samt rangordnar med bäst längst upp', async () => {
        vi.stubEnv('VITE_GEMINI_KEY', 'valid-api-key');
        const mockApiResponse = {
            models: [
                {
                    name: 'models/gemini-2.5-flash-image',
                    displayName: 'Nano Banana',
                    description: 'Gemini 2.5 Flash Preview Image',
                    supportedGenerationMethods: ['generateContent'],
                },
                {
                    name: 'models/nano-banana-pro-preview',
                    displayName: 'Nano Banana Pro',
                    description: 'Image preview',
                    supportedGenerationMethods: ['generateContent'],
                },
                {
                    name: 'models/gemini-2.5-flash-preview-tts',
                    displayName: 'Gemini 2.5 Flash Preview TTS',
                    description: 'Gemini 2.5 Flash Preview TTS',
                    supportedGenerationMethods: ['generateContent'],
                },
                {
                    name: 'models/gemini-2.5-flash-lite',
                    displayName: 'Gemini 2.5 Flash-Lite',
                    description: 'Lite version',
                    supportedGenerationMethods: ['generateContent'],
                },
                {
                    name: 'models/gemini-3.8-flash',
                    displayName: 'Gemini 3.8 Flash',
                    description: 'Gemini 3.8 Flash',
                    supportedGenerationMethods: ['generateContent'],
                },
                {
                    name: 'models/gemini-2.5-flash',
                    displayName: 'Gemini 2.5 Flash',
                    description: 'Gemini 2.5 Flash',
                    supportedGenerationMethods: ['generateContent'],
                },
            ],
        };

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
            ok: true,
            json: async () => mockApiResponse,
        } as Response);

        const { fetchAvailableGeminiModels } = await import('./aiService');
        const models = await fetchAvailableGeminiModels(true);

        // Bild- och TTS-modeller ska ha filtrerats bort helt
        expect(models.some(m => m.id.includes('image'))).toBe(false);
        expect(models.some(m => m.id.includes('banana'))).toBe(false);
        expect(models.some(m => m.id.includes('tts'))).toBe(false);

        // Rangordning: 3.8 Flash ska vara överst, följt av 2.5 Flash och därefter 2.5 Flash-Lite
        expect(models.map(m => m.id)).toEqual([
            'gemini-3.8-flash',
            'gemini-2.5-flash',
            'gemini-2.5-flash-lite',
        ]);

        // Kontrollera att beskrivning och badge förklarar styrkor
        expect(models[0].badge).toBe('Toppval');
        expect(models[0].description).toContain('Googles senaste');

        fetchSpy.mockRestore();
    });

    it('calculateModelScore ger högre poäng till nyare versioner och fullvärdiga Flash/Pro-modeller', async () => {
        const { calculateModelScore } = await import('./aiService');

        const score38Flash = calculateModelScore('gemini-3.8-flash');
        const score36Flash = calculateModelScore('gemini-3.6-flash');
        const score25Flash = calculateModelScore('gemini-2.5-flash');
        const score25Lite = calculateModelScore('gemini-2.5-flash-lite');

        expect(score38Flash).toBeGreaterThan(score36Flash);
        expect(score36Flash).toBeGreaterThan(score25Flash);
        expect(score25Flash).toBeGreaterThan(score25Lite);
    });

    it('getSuggestedAlternativeModel föreslår bästa alternativa modell förutom den aktiva', async () => {
        const { getSuggestedAlternativeModel, setActiveModelId } = await import('./aiService');

        // Om aktiv modell är 3.8 Flash ska den föreslå 3.6 Flash
        const altFor38 = getSuggestedAlternativeModel('gemini-3.8-flash');
        expect(altFor38.id).toBe('gemini-3.6-flash');

        // Om aktiv modell är 2.5 Flash ska den föreslå toppmodellen 3.8 Flash
        const altFor25 = getSuggestedAlternativeModel('gemini-2.5-flash');
        expect(altFor25.id).toBe('gemini-3.8-flash');

        // Testa att setActiveModelId sparar till localStorage
        setActiveModelId('gemini-3.6-flash');
        const altFromStored = getSuggestedAlternativeModel();
        expect(altFromStored.id).toBe('gemini-3.8-flash');
    });

    it('toUserFriendlyError inkluderar förslag på alternativ modell om det anges', async () => {
        const { toUserFriendlyError } = await import('./aiService');

        const suggested = {
            id: 'gemini-3.6-flash',
            name: 'Gemini 3.6 Flash',
            description: 'Snabb och modern',
            performanceIndex: 9.4,
        };

        const errorMsg = toUserFriendlyError(new Error('503 model is overloaded'), suggested);
        expect(errorMsg).toContain('AI-modellen är tillfälligt överbelastad');
        expect(errorMsg).toContain('Förslag: Prova att byta till Gemini 3.6 Flash i Inställningar');
    });
});


