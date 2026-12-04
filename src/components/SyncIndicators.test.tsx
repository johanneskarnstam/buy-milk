import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useApp } from '../context/AppContext';
import { OfflineIndicator } from './OfflineIndicator';
import { SyncIndicator } from './SyncIndicator';

vi.mock('../context/AppContext');
vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, defaultValue?: string, options?: Record<string, unknown>) =>
            (defaultValue || key).replace(
                /\{\{(\w+)\}\}/g,
                (_match: string, name: string) => String(options?.[name] ?? '')
            ),
    }),
}));

function setOnline(online: boolean) {
    Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: online,
    });
}

describe('sync indicators', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setOnline(true);
    });

    it('shows a discreet syncing dot with an accessible pending change count', () => {
        vi.mocked(useApp).mockReturnValue({
            isSyncing: true,
            pendingChanges: 3,
        } as unknown as ReturnType<typeof useApp>);

        render(<SyncIndicator />);

        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveAttribute('aria-label', 'Synkar 3');
        expect(screen.getByRole('status')).toHaveClass('h-2.5');
        expect(screen.getByRole('status')).toHaveClass('w-2.5');
    });

    it('hides the syncing status while no changes are pending', async () => {
        vi.mocked(useApp).mockReturnValue({
            isSyncing: false,
            pendingChanges: 0,
        } as unknown as ReturnType<typeof useApp>);

        const { container } = render(<SyncIndicator />);

        await waitFor(() => expect(container).toBeEmptyDOMElement());
    });

    it('shows a compact offline status without a full-width banner', () => {
        setOnline(false);
        vi.mocked(useApp).mockReturnValue({
            pendingChanges: 2,
        } as unknown as ReturnType<typeof useApp>);

        render(<OfflineIndicator />);

        const status = screen.getByRole('status');
        expect(status).toHaveTextContent('Offline');
        expect(status).not.toHaveClass('left-0');
        expect(status).not.toHaveClass('right-0');
    });
});
