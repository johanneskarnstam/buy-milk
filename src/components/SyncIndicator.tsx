import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApp } from '../context/AppContext';

export const SyncIndicator: React.FC = () => {
    const { t } = useTranslation();
    const { isSyncing, pendingChanges } = useApp();
    const [isOnline, setIsOnline] = useState(() => navigator.onLine);
    const [isVisible, setIsVisible] = useState(false);
    const [isLeaving, setIsLeaving] = useState(false);

    useEffect(() => {
        const handleOnline = () => setIsOnline(true);
        const handleOffline = () => setIsOnline(false);

        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        return () => {
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
        };
    }, []);

    useEffect(() => {
        if (isSyncing && isOnline) {
            setIsLeaving(false);
            setIsVisible(true);
            return;
        }

        if (isVisible) {
            setIsLeaving(true);
            const timeout = window.setTimeout(() => {
                setIsVisible(false);
                setIsLeaving(false);
            }, 300);
            return () => window.clearTimeout(timeout);
        }
    }, [isSyncing, isOnline, isVisible]);

    if (!isVisible) return null;

    return (
        <div
            className={`fixed top-2 right-2 z-[100] h-2.5 w-2.5 rounded-full bg-blue-500 shadow-sm animate-pulse md:top-3 md:right-3 ${
                isLeaving
                    ? 'animate-out fade-out zoom-out-75 duration-300'
                    : 'animate-in fade-in zoom-in-75 duration-500'
            }`}
            role="status"
            aria-live="polite"
            aria-label={pendingChanges > 0
                ? t('common.syncingCompactWithCount', 'Synkar {{count}}', { count: pendingChanges })
                : t('common.syncingCompact', 'Synkar...')}
            title={pendingChanges > 0
                ? t('common.syncingCompactWithCount', 'Synkar {{count}}', { count: pendingChanges })
                : t('common.syncingCompact', 'Synkar...')}
        >
            <span className="sr-only">
                {pendingChanges > 0
                    ? t('common.syncingCompactWithCount', 'Synkar {{count}}', { count: pendingChanges })
                    : t('common.syncingCompact', 'Synkar...')}
            </span>
        </div>
    );
};