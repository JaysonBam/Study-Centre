import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { getConfig, getConfigEntries, saveConfigEntries, saveConfigEntry } from '@/api/settings';
import { readSnapshot, writeSnapshot } from '@/shared/lib/persistentReads';
import {
  defaultEmailSignature,
  defaultEmailTemplates,
  normalizeEmailSignature,
  normalizeEmailTemplates,
  type EmailSignature,
  type EmailTemplate,
  type EmailTemplateKey,
  type EmailTemplates,
} from '@/features/gmail/model/emailTemplates';
import {
  DEFAULT_FILAMENT_SOURCE,
  normalizeFilamentSource,
  type FilamentSource,
} from '@/features/settings/model/filamentSource.ts';
import { normalizeFilamentSettings, type Filament } from '@/features/settings/model/settingsConfig';

export type { Filament } from '@/features/settings/model/settingsConfig';

export interface Module {
  id: string;
  code: string;
  lecturer: string;
  modulePayment?: boolean;
  defaultFilamentSource?: FilamentSource;
}

interface SettingsContextType {
  settingsLoading: boolean;
  settingsLoadError: string | null;
  settingsSaveError: string | null;
  staffList: string[];
  printers: string[];
  brands: string[];
  modules: Module[];
  filaments: Filament[];
  providedFilamentPricePerGram: number;
  getFilamentPrice: (type: string) => number;
  setProvidedFilamentPricePerGram: (price: number) => void;
  addStaff: (name: string) => void;
  removeStaff: (name: string) => void;
  addPrinter: (name: string) => void;
  removePrinter: (name: string) => void;
  addBrand: (name: string) => void;
  removeBrand: (name: string) => void;
  addModule: (
    code: string,
    lecturer: string,
    modulePayment?: boolean,
    defaultFilamentSource?: FilamentSource,
  ) => void;
  removeModule: (id: string) => void;
  updateModule: (id: string, updates: Partial<Module>) => void;
  addFilament: (filament: Omit<Filament, 'id'>) => void;
  removeFilament: (id: string) => void;
  updateFilament: (id: string, updates: Partial<Filament>) => void;
  emailTemplates: EmailTemplates;
  updateEmailTemplate: (key: EmailTemplateKey, updates: Partial<EmailTemplate>) => void;
  emailSignature: EmailSignature;
  updateEmailSignature: (updates: Partial<EmailSignature>) => void;
  emailSettingsSaving: boolean;
  emailSettingsSaveError: string | null;
  saveEmailSettings: () => Promise<boolean>;
  refreshEmailSettings: () => Promise<{ emailTemplates: EmailTemplates; emailSignature: EmailSignature }>;
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);
const SETTINGS_SAVE_DEBOUNCE_MS = 600;
const SETTINGS_SNAPSHOT_KEY = 'settings-config-v1';

// eslint-disable-next-line react-refresh/only-export-components
export const useSettings = () => {
  const context = useContext(SettingsContext);
  if (!context) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return context;
};

export const SettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isLoaded, setIsLoaded] = useState(false);
  const [settingsLoadError, setSettingsLoadError] = useState<string | null>(null);
  const [settingsSaveError, setSettingsSaveError] = useState<string | null>(null);
  const saveTimersRef = useRef<Record<string, number>>({});
  const dirtyKeysRef = useRef<Set<string>>(new Set());
  const keyGenerationRef = useRef<Record<string, number>>({});
  const inFlightSavesRef = useRef<Map<string, number>>(new Map());
  const cachedConfigRef = useRef<Record<string, unknown>>({});

  const markDirty = (key: string) => {
    dirtyKeysRef.current.add(key);
    keyGenerationRef.current[key] = (keyGenerationRef.current[key] ?? 0) + 1;
  };

  const [staffList, setStaffList] = useState<string[]>([]);
  const [printers, setPrinters] = useState<string[]>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [modules, setModules] = useState<Module[]>([]);
  const [filaments, setFilaments] = useState<Filament[]>(() => normalizeFilamentSettings([]));
  const [providedFilamentPricePerGram, setProvidedFilamentPricePerGramState] = useState(0);
  const [emailTemplates, setEmailTemplates] = useState<EmailTemplates>(defaultEmailTemplates);
  const [emailSignature, setEmailSignature] = useState<EmailSignature>(defaultEmailSignature);
  const [emailSettingsSaving, setEmailSettingsSaving] = useState(false);
  const [emailSettingsSaveError, setEmailSettingsSaveError] = useState<string | null>(null);

  const applyConfigMap = useCallback(
    (
      configMap: Record<string, unknown>,
      preserveDirty: boolean,
      options?: { partial?: boolean; requestGenerations?: Record<string, number> },
    ) => {
      const partial = options?.partial ?? false;
      const requestGenerations = options?.requestGenerations;
      const shouldApply = (key: string) =>
        !preserveDirty ||
        (!dirtyKeysRef.current.has(key) &&
          !(key in saveTimersRef.current) &&
          !(inFlightSavesRef.current.get(key) ?? 0) &&
          (!requestGenerations || (keyGenerationRef.current[key] ?? 0) === (requestGenerations[key] ?? 0)));

      const nextCached = { ...cachedConfigRef.current };
      for (const [key, value] of Object.entries(configMap)) {
        if (shouldApply(key)) nextCached[key] = value;
      }
      cachedConfigRef.current = nextCached;

      if (shouldApply('settings_staff') && Array.isArray(configMap.settings_staff)) {
        setStaffList(configMap.settings_staff as string[]);
      }
      if (shouldApply('settings_printers') && Array.isArray(configMap.settings_printers)) {
        setPrinters(configMap.settings_printers as string[]);
      }
      if (shouldApply('settings_brands') && Array.isArray(configMap.settings_brands)) {
        setBrands(configMap.settings_brands as string[]);
      }
      if (shouldApply('settings_modules') && Array.isArray(configMap.settings_modules)) {
        setModules(
          (configMap.settings_modules as Module[]).map((module) => ({
            ...module,
            defaultFilamentSource: normalizeFilamentSource(module.defaultFilamentSource),
          })),
        );
      }
      if (shouldApply('settings_filaments') && (!partial || 'settings_filaments' in configMap)) {
        setFilaments(normalizeFilamentSettings(configMap.settings_filaments));
      }
      if (
        shouldApply('settings_provided_filament_price_per_gram') &&
        typeof configMap.settings_provided_filament_price_per_gram === 'number'
      ) {
        setProvidedFilamentPricePerGramState(configMap.settings_provided_filament_price_per_gram);
      }
      if (shouldApply('settings_email_templates') && (!partial || 'settings_email_templates' in configMap)) {
        setEmailTemplates(normalizeEmailTemplates(configMap.settings_email_templates));
      }
      if (shouldApply('settings_email_signature') && (!partial || 'settings_email_signature' in configMap)) {
        setEmailSignature(normalizeEmailSignature(configMap.settings_email_signature));
      }
    },
    [],
  );

  useEffect(() => {
    let active = true;
    let hydrated = false;
    let refreshed = false;

    const hydrate = async () => {
      const startGenerations = { ...keyGenerationRef.current };
      const saved = await readSnapshot<Record<string, unknown>>(SETTINGS_SNAPSHOT_KEY);
      if (!active || refreshed || !saved || typeof saved !== 'object') return;
      hydrated = true;
      applyConfigMap(saved, true, { requestGenerations: startGenerations });
      setIsLoaded(true);
    };

    const loadConfig = async () => {
      setSettingsLoadError(null);
      const startGenerations = { ...keyGenerationRef.current };

      try {
        const { data, error } = await getConfig();
        if (!active) return;
        if (error) {
          if (!hydrated) setSettingsLoadError(error.message || 'Failed to load settings.');
          return;
        }

        const configMap = (data ?? []).reduce(
          (acc, row) => ({ ...acc, [row.key]: row.value }),
          {} as Record<string, unknown>,
        );
        refreshed = true;
        applyConfigMap(configMap, true, { requestGenerations: startGenerations });
        void writeSnapshot(SETTINGS_SNAPSHOT_KEY, cachedConfigRef.current);
      } catch (error) {
        if (!active) return;
        const message = error instanceof Error ? error.message : 'Unexpected settings load failure.';
        if (!hydrated) setSettingsLoadError(message);
      } finally {
        if (active) setIsLoaded(true);
      }
    };

    void hydrate();
    void loadConfig();
    return () => {
      active = false;
    };
  }, [applyConfigMap]);

  const queueConfigSave = useCallback(
    (key: string, value: unknown) => {
      if (!isLoaded || settingsLoadError) return;
      if (!dirtyKeysRef.current.has(key)) return;
      dirtyKeysRef.current.delete(key);

      setSettingsSaveError(null);

      window.clearTimeout(saveTimersRef.current[key]);
      saveTimersRef.current[key] = window.setTimeout(() => {
        delete saveTimersRef.current[key];
        inFlightSavesRef.current.set(key, (inFlightSavesRef.current.get(key) ?? 0) + 1);
        void (async () => {
          let failed = false;
          try {
            const { error } = await saveConfigEntry(key, value);
            if (error) {
              failed = true;
              setSettingsSaveError(error.message || `Failed to save ${key}.`);
            } else {
              cachedConfigRef.current = { ...cachedConfigRef.current, [key]: value };
              void writeSnapshot(SETTINGS_SNAPSHOT_KEY, cachedConfigRef.current);
            }
          } catch (error) {
            failed = true;
            const message = error instanceof Error ? error.message : `Failed to save ${key}.`;
            setSettingsSaveError(message);
          } finally {
            const remaining = (inFlightSavesRef.current.get(key) ?? 1) - 1;
            if (remaining > 0) inFlightSavesRef.current.set(key, remaining);
            else inFlightSavesRef.current.delete(key);
            if (failed && key in cachedConfigRef.current) {
              applyConfigMap({ [key]: cachedConfigRef.current[key] }, true, { partial: true });
            }
          }
        })();
      }, SETTINGS_SAVE_DEBOUNCE_MS);
    },
    [applyConfigMap, isLoaded, settingsLoadError],
  );

  useEffect(() => {
    return () => {
      Object.values(saveTimersRef.current).forEach((timerId) => window.clearTimeout(timerId));
      saveTimersRef.current = {};
    };
  }, []);

  // Persistence
  useEffect(() => {
    queueConfigSave('settings_staff', staffList);
  }, [staffList, queueConfigSave]);

  useEffect(() => {
    queueConfigSave('settings_printers', printers);
  }, [printers, queueConfigSave]);

  useEffect(() => {
    queueConfigSave('settings_brands', brands);
  }, [brands, queueConfigSave]);

  useEffect(() => {
    queueConfigSave('settings_modules', modules);
  }, [modules, queueConfigSave]);

  useEffect(() => {
    queueConfigSave('settings_filaments', filaments);
  }, [filaments, queueConfigSave]);

  useEffect(() => {
    queueConfigSave('settings_provided_filament_price_per_gram', providedFilamentPricePerGram);
  }, [providedFilamentPricePerGram, queueConfigSave]);

  // Actions
  const setProvidedFilamentPricePerGram = (price: number) => {
    markDirty('settings_provided_filament_price_per_gram');
    setProvidedFilamentPricePerGramState(price);
  };

  const addStaff = (name: string) => {
    markDirty('settings_staff');
    setStaffList((prev) => [...prev, name]);
  };
  const removeStaff = (name: string) => {
    markDirty('settings_staff');
    setStaffList((prev) => prev.filter((s) => s !== name));
  };

  const addPrinter = (name: string) => {
    markDirty('settings_printers');
    setPrinters((prev) => [...prev, name]);
  };
  const removePrinter = (name: string) => {
    markDirty('settings_printers');
    setPrinters((prev) => prev.filter((p) => p !== name));
  };

  const addBrand = (name: string) => {
    markDirty('settings_brands');
    setBrands((prev) => [...prev, name]);
  };
  const removeBrand = (name: string) => {
    markDirty('settings_brands');
    setBrands((prev) => prev.filter((b) => b !== name));
  };

  const addModule = (
    code: string,
    lecturer: string,
    modulePayment: boolean = false,
    defaultFilamentSource: FilamentSource = DEFAULT_FILAMENT_SOURCE,
  ) => {
    markDirty('settings_modules');
    setModules((prev) => [
      ...prev,
      {
        id: uuidv4(),
        code,
        lecturer,
        modulePayment,
        defaultFilamentSource: normalizeFilamentSource(defaultFilamentSource),
      },
    ]);
  };
  const removeModule = (id: string) => {
    markDirty('settings_modules');
    setModules((prev) => prev.filter((m) => m.id !== id));
  };
  const updateModule = (id: string, updates: Partial<Module>) => {
    markDirty('settings_modules');
    const normalizedUpdates =
      'defaultFilamentSource' in updates
        ? {
            ...updates,
            defaultFilamentSource: normalizeFilamentSource(updates.defaultFilamentSource),
          }
        : updates;
    setModules((prev) => prev.map((m) => (m.id === id ? { ...m, ...normalizedUpdates } : m)));
  };

  const addFilament = (f: Omit<Filament, 'id'>) => {
    markDirty('settings_filaments');
    setFilaments((prev) => {
      if (prev.some((filament) => filament.type.toLowerCase() === f.type.toLowerCase())) {
        return prev;
      }

      return normalizeFilamentSettings([...prev, { ...f, id: uuidv4() }]);
    });
  };
  const removeFilament = (id: string) => {
    markDirty('settings_filaments');
    setFilaments((prev) => normalizeFilamentSettings(prev.filter((f) => f.id !== id)));
  };
  const updateFilament = (id: string, updates: Partial<Filament>) => {
    markDirty('settings_filaments');
    setFilaments((prev) =>
      normalizeFilamentSettings(prev.map((f) => (f.id === id ? { ...f, ...updates } : f))),
    );
  };

  const updateEmailTemplate = (key: EmailTemplateKey, updates: Partial<EmailTemplate>) => {
    markDirty('settings_email_templates');
    setEmailSettingsSaveError(null);
    setEmailTemplates((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        ...updates,
        key,
      },
    }));
  };

  const updateEmailSignature = (updates: Partial<EmailSignature>) => {
    markDirty('settings_email_signature');
    setEmailSettingsSaveError(null);
    setEmailSignature((prev) => ({ ...prev, ...updates }));
  };

  const refreshEmailSettings = async () => {
    const { data, error } = await getConfigEntries(['settings_email_templates', 'settings_email_signature']);

    if (error) {
      return { emailTemplates, emailSignature };
    }

    const configMap = (data ?? []).reduce(
      (acc, row) => ({ ...acc, [row.key]: row.value }),
      {} as Record<string, unknown>,
    );
    const refreshedTemplates = normalizeEmailTemplates(configMap.settings_email_templates);
    const refreshedSignature = normalizeEmailSignature(configMap.settings_email_signature);

    setEmailTemplates(refreshedTemplates);
    setEmailSignature(refreshedSignature);

    return {
      emailTemplates: refreshedTemplates,
      emailSignature: refreshedSignature,
    };
  };

  const saveEmailSettings = async () => {
    if (!isLoaded || settingsLoadError) return false;

    setEmailSettingsSaving(true);
    setEmailSettingsSaveError(null);

    try {
      const { error } = await saveConfigEntries([
        { key: 'settings_email_templates', value: emailTemplates },
        { key: 'settings_email_signature', value: emailSignature },
      ]);

      if (error) {
        setEmailSettingsSaveError(error.message || 'Email settings were not saved.');
        return false;
      }

      dirtyKeysRef.current.delete('settings_email_templates');
      dirtyKeysRef.current.delete('settings_email_signature');
      cachedConfigRef.current = {
        ...cachedConfigRef.current,
        settings_email_templates: emailTemplates,
        settings_email_signature: emailSignature,
      };
      void writeSnapshot(SETTINGS_SNAPSHOT_KEY, cachedConfigRef.current);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected email settings save failure.';
      setEmailSettingsSaveError(message);
      return false;
    } finally {
      setEmailSettingsSaving(false);
    }
  };

  const getFilamentPrice = (type: string) => {
    const match = filaments.find((f) => f.type.toLowerCase() === type.toLowerCase());
    return match ? match.pricePerGram : 0;
  };

  return (
    <SettingsContext.Provider
      value={{
        settingsLoading: !isLoaded,
        settingsLoadError,
        settingsSaveError,
        staffList,
        printers,
        brands,
        modules,
        filaments,
        providedFilamentPricePerGram,
        getFilamentPrice,
        setProvidedFilamentPricePerGram,
        addStaff,
        removeStaff,
        addPrinter,
        removePrinter,
        addBrand,
        removeBrand,
        addModule,
        removeModule,
        updateModule,
        addFilament,
        removeFilament,
        updateFilament,
        emailTemplates,
        updateEmailTemplate,
        emailSignature,
        updateEmailSignature,
        emailSettingsSaving,
        emailSettingsSaveError,
        saveEmailSettings,
        refreshEmailSettings,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
};
