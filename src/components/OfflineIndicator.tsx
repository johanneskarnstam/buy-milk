import React, { useState, useEffect } from 'react';
import { WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useApp } from '../context/AppContext';

export const OfflineIndicator: React.FC = () => {
    const { t } = useTranslation();
    const { pendingChanges } = useApp();
    const [isOffline, setIsOffline] = useState(!navigator.onLine);

    useEffect(() => {
        const handleOnline = () => setIsOffline(false);
        const handleOffline = () => setIsOffline(true);

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);

        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    if (!isOffline) return null;

    return (
        <div
            className="fixed top-3 right-3 z-[100] flex items-center gap-1.5 rounded-full bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white shadow-md animate-in fade-in slide-in-from-top-2 duration-200 md:top-4 md:right-4"
            role="status"
            aria-live="polite"
        >
            <WifiOff size={14} />
            <span>
                {pendingChanges > 0
                    ? t('common.offlineCompactWithCount', 'Offline · {{count}} osynkade', { count: pendingChanges })
                    : t('common.offlineCompact', 'Offline · sparar lokalt')}
            </span>
        </div>
    );
};
