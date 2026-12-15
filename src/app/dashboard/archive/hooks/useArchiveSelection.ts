'use client';

import { useState, useCallback, useEffect } from 'react';
import { DeclarationWithRawData } from '../types';

interface UseArchiveSelectionProps {
    paginatedDocs: DeclarationWithRawData[];
    selectionScope: string;
}

/**
 * Хук для управління виділенням декларацій.
 * 
 * **Функціонал:**
 * - Виділення/зняття виділення всіх декларацій на поточній сторінці
 * - Виділення/зняття виділення окремої декларації
 * - Отримання стану виділення
 * 
 * **Повертає:**
 * - `selectedIds` - Set з ID виділених декларацій
 * - `handleSelectAll` - функція для виділення/зняття виділення всіх
 * - `handleSelectOne` - функція для виділення/зняття виділення однієї
 * - `clearSelection` - функція для очищення виділення
 */
const emptySelection = new Set<string>();

export function useArchiveSelection({ paginatedDocs, selectionScope }: UseArchiveSelectionProps) {
    const [selection, setSelection] = useState(() => ({ scope: selectionScope, ids: emptySelection }));
    const selectedIds = selection.scope === selectionScope ? selection.ids : emptySelection;
    useEffect(() => {
        setSelection(previous => previous.scope === selectionScope ? previous : { scope: selectionScope, ids: emptySelection });
    }, [selectionScope]);

    const handleSelectAll = useCallback((checked: boolean) => {
        if (checked) {
            setSelection({ scope: selectionScope, ids: new Set(paginatedDocs.map(doc => doc.id)) });
        } else {
            setSelection({ scope: selectionScope, ids: emptySelection });
        }
    }, [paginatedDocs, selectionScope]);

    const handleSelectOne = useCallback((id: string, checked: boolean) => {
        setSelection(prev => {
            const newSelected = new Set(prev.scope === selectionScope ? prev.ids : emptySelection);
            if (checked) {
                newSelected.add(id);
            } else {
                newSelected.delete(id);
            }
            return { scope: selectionScope, ids: newSelected };
        });
    }, [selectionScope]);

    const clearSelection = useCallback(() => {
        setSelection(previous => previous.scope === selectionScope ? { scope: selectionScope, ids: emptySelection } : previous);
    }, [selectionScope]);

    return {
        selectedIds,
        handleSelectAll,
        handleSelectOne,
        clearSelection
    };
}
