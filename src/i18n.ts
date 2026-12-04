import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import en from './locales/en.json';
import sv from './locales/sv.json';

if (typeof window !== 'undefined' && window.localStorage) {
    try {
        const oldLang = localStorage.getItem('buymilk_language');
        if (oldLang && !localStorage.getItem('buy-milk_language')) {
            localStorage.setItem('buy-milk_language', oldLang);
        }
        const foodHeroLang = localStorage.getItem('foodhero_language');
        if (foodHeroLang && !localStorage.getItem('buy-milk_language')) {
            localStorage.setItem('buy-milk_language', foodHeroLang);
        }
    } catch {
        // Ignore storage access errors
    }
}

i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
        resources: {
            en: { translation: en },
            sv: { translation: sv },
        },
        fallbackLng: 'sv',
        detection: {
            order: ['localStorage', 'querystring'],
            lookupLocalStorage: 'buy-milk_language',
            caches: ['localStorage'],
        },
        interpolation: {
            escapeValue: false,
        },
    });

export default i18n;
