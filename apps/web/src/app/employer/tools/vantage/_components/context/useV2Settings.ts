"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { v2Api, type V2Settings } from "../../v2-api";

export type V2SettingsDraft = Pick<V2Settings, "goals" | "personaIds">;

/**
 * Your goals and the agents that may take tasks in your plans: one settings
 * record, read once Context knows V2 is on, written whole. Goals and agents
 * each save the other's last saved value unchanged, one save at a time.
 */
export function useV2Settings(enabled: boolean) {
    const [settings, setSettings] = useState<V2Settings | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [saving, setSaving] = useState(false);
    const mounted = useRef(false);
    const request = useRef(0);
    const pending = useRef(false);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const reload = useCallback(async () => {
        const id = ++request.current;
        setLoadFailed(false);
        try {
            const next = await v2Api.settings();
            if (mounted.current && id === request.current) setSettings(next);
        } catch {
            if (mounted.current && id === request.current) setLoadFailed(true);
        }
    }, []);

    useEffect(() => {
        if (enabled) void reload();
    }, [enabled, reload]);

    /**
     * Saves both lists. Resolves false when another save is still running
     * (nothing is sent); rejects when the save fails, leaving what was saved.
     */
    const save = useCallback(async (next: V2SettingsDraft) => {
        if (pending.current) return false;
        pending.current = true;
        setSaving(true);
        try {
            const saved = await v2Api.saveSettings(next);
            if (mounted.current) setSettings(saved);
            return true;
        } finally {
            pending.current = false;
            if (mounted.current) setSaving(false);
        }
    }, []);

    return {
        settings,
        loading: enabled && settings === null && !loadFailed,
        loadFailed,
        saving,
        reload,
        save,
    };
}
