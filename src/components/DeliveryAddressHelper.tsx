import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  MapPin,
  Search,
  Loader2,
  Building2,
  Package,
  Mail,
  X,
  Check,
  ChevronDown,
} from 'lucide-react';

export interface CitySuggestion {
  ref: string;
  deliveryCityRef: string;
  name: string;
  present: string;
  area: string;
  region: string;
  warehousesCount: number;
}

export interface WarehouseSuggestion {
  id: string;
  title: string;
  shortAddress: string;
  number: string;
  kind: 'branch' | 'postomat' | 'ukrposhta';
  maxWeight?: number;
  postcode?: string;
}

interface DeliveryAddressHelperProps {
  deliveryMethod: 'nova_poshta' | 'ukrposhta';
  city: string;
  address: string;
  onCityChange: (city: string) => void;
  onAddressChange: (address: string) => void;
}

const QUICK_POPULAR_CITIES: CitySuggestion[] = [
  { ref: 'e718a680-4b33-11e4-ab6d-005056801329', deliveryCityRef: '8d5a980d-391c-11dd-90d9-001a92567626', name: 'Київ', present: 'м. Київ, Київська обл.', area: 'Київська', region: '', warehousesCount: 13085 },
  { ref: 'e71abb60-4b33-11e4-ab6d-005056801329', deliveryCityRef: 'db5c88f5-391c-11dd-90d9-001a92567626', name: 'Львів', present: 'м. Львів, Львівська обл.', area: 'Львівська', region: '', warehousesCount: 3869 },
  { ref: 'e71c2a15-4b33-11e4-ab6d-005056801329', deliveryCityRef: 'db5c88d0-391c-11dd-90d9-001a92567626', name: 'Одеса', present: 'м. Одеса, Одеська обл.', area: 'Одеська', region: '', warehousesCount: 2995 },
  { ref: 'e717110a-4b33-11e4-ab6d-005056801329', deliveryCityRef: 'db5c88f0-391c-11dd-90d9-001a92567626', name: 'Дніпро', present: 'м. Дніпро, Дніпропетровська обл.', area: 'Дніпропетровська', region: '', warehousesCount: 4746 },
  { ref: 'e71f8842-4b33-11e4-ab6d-005056801329', deliveryCityRef: 'db5c88e0-391c-11dd-90d9-001a92567626', name: 'Харків', present: 'м. Харків, Харківська обл.', area: 'Харківська', region: '', warehousesCount: 3305 },
  { ref: 'e71629ab-4b33-11e4-ab6d-005056801329', deliveryCityRef: 'db5c88de-391c-11dd-90d9-001a92567626', name: 'Вінниця', present: 'м. Вінниця, Вінницька обл.', area: 'Вінницька', region: '', warehousesCount: 1662 },
  { ref: 'e71d006d-4b33-11e4-ab6d-005056801329', deliveryCityRef: 'db5c8892-391c-11dd-90d9-001a92567626', name: 'Полтава', present: 'м. Полтава, Полтавська обл.', area: 'Полтавська', region: '', warehousesCount: 1228 },
  { ref: 'e717bce9-4b33-11e4-ab6d-005056801329', deliveryCityRef: 'db5c88c6-391c-11dd-90d9-001a92567626', name: 'Запоріжжя', present: 'м. Запоріжжя, Запорізька обл.', area: 'Запорізька', region: '', warehousesCount: 2227 },
];

export const DeliveryAddressHelper: React.FC<DeliveryAddressHelperProps> = ({
  deliveryMethod,
  city,
  address,
  onCityChange,
  onAddressChange,
}) => {
  const [selectedCityRef, setSelectedCityRef] = useState<string>('');
  const [selectedCityName, setSelectedCityName] = useState<string>('');

  // City dropdown state
  const [isCityOpen, setIsCityOpen] = useState(false);
  const [citySuggestions, setCitySuggestions] = useState<CitySuggestion[]>(QUICK_POPULAR_CITIES);
  const [cityLoading, setCityLoading] = useState(false);
  const [cityHighlight, setCityHighlight] = useState(-1);

  // Warehouse dropdown state
  const [isBranchOpen, setIsBranchOpen] = useState(false);
  const [branchSuggestions, setBranchSuggestions] = useState<WarehouseSuggestion[]>([]);
  const [branchLoading, setBranchLoading] = useState(false);
  const [branchHighlight, setBranchHighlight] = useState(-1);
  const [branchKind, setBranchKind] = useState<'all' | 'branch' | 'postomat'>('all');
  const [branchHasSearched, setBranchHasSearched] = useState(false);

  const cityContainerRef = useRef<HTMLDivElement>(null);
  const branchContainerRef = useRef<HTMLDivElement>(null);
  const branchInputRef = useRef<HTMLInputElement>(null);
  const cityAbortRef = useRef<AbortController | null>(null);
  const branchAbortRef = useRef<AbortController | null>(null);

  // Close dropdowns on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (cityContainerRef.current && !cityContainerRef.current.contains(event.target as Node)) {
        setIsCityOpen(false);
      }
      if (branchContainerRef.current && !branchContainerRef.current.contains(event.target as Node)) {
        setIsBranchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Reset branch filter when carrier switches
  useEffect(() => {
    setBranchKind('all');
    setBranchSuggestions([]);
    setBranchHasSearched(false);
  }, [deliveryMethod]);

  // Debounced city search
  useEffect(() => {
    const query = city.trim();
    if (!query) {
      setCitySuggestions(QUICK_POPULAR_CITIES);
      setCityLoading(false);
      return;
    }

    // If the input already equals the chosen city label, don't refetch noise
    if (selectedCityRef && query === selectedCityName) {
      return;
    }

    const timer = setTimeout(async () => {
      cityAbortRef.current?.abort();
      const controller = new AbortController();
      cityAbortRef.current = controller;
      setCityLoading(true);

      try {
        const resp = await fetch(
          `/api/delivery/cities?q=${encodeURIComponent(query)}&limit=12`,
          { signal: controller.signal }
        );
        if (!resp.ok) throw new Error('City fetch failed');
        const data = await resp.json();
        const items: CitySuggestion[] = Array.isArray(data?.cities) ? data.cities : [];
        setCitySuggestions(items);
        setCityHighlight(items.length > 0 ? 0 : -1);
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          const qLower = query.toLowerCase();
          setCitySuggestions(
            QUICK_POPULAR_CITIES.filter(
              c => c.name.toLowerCase().includes(qLower) || c.present.toLowerCase().includes(qLower)
            )
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setCityLoading(false);
        }
      }
    }, 220);

    return () => clearTimeout(timer);
  }, [city, selectedCityRef, selectedCityName]);

  // Fetch warehouses/branches for chosen or typed city
  const fetchBranches = useCallback(
    async (opts: { cityRef: string; cityText: string; query: string; kind: 'all' | 'branch' | 'postomat' }) => {
      const trimmedCity = opts.cityText.trim();
      if (!opts.cityRef && trimmedCity.length < 2) {
        setBranchSuggestions([]);
        setBranchHasSearched(false);
        return;
      }

      branchAbortRef.current?.abort();
      const controller = new AbortController();
      branchAbortRef.current = controller;
      setBranchLoading(true);

      try {
        const params = new URLSearchParams({
          provider: deliveryMethod,
          cityRef: opts.cityRef,
          cityName: trimmedCity,
          q: opts.query.trim(),
          kind: deliveryMethod === 'nova_poshta' ? opts.kind : 'all',
          limit: '30',
        });
        const resp = await fetch(`/api/delivery/warehouses?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!resp.ok) throw new Error('Warehouse fetch failed');
        const data = await resp.json();
        const list: WarehouseSuggestion[] = Array.isArray(data?.warehouses) ? data.warehouses : [];
        if (data?.resolvedCity?.deliveryCityRef && !opts.cityRef) {
          setSelectedCityRef(data.resolvedCity.deliveryCityRef);
        }
        setBranchSuggestions(list);
        setBranchHasSearched(true);
        setBranchHighlight(list.length > 0 ? 0 : -1);
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          setBranchSuggestions([]);
          setBranchHasSearched(true);
        }
      } finally {
        if (!controller.signal.aborted) {
          setBranchLoading(false);
        }
      }
    },
    [deliveryMethod]
  );

  // Trigger debounced branch search while branch dropdown is open
  useEffect(() => {
    if (!isBranchOpen) return;
    const trimmedCity = city.trim();
    if (!selectedCityRef && trimmedCity.length < 2) return;

    const timer = setTimeout(() => {
      fetchBranches({
        cityRef: selectedCityRef,
        cityText: trimmedCity,
        query: address,
        kind: branchKind,
      });
    }, 220);

    return () => clearTimeout(timer);
  }, [isBranchOpen, selectedCityRef, city, address, branchKind, fetchBranches]);

  const handleSelectCity = (item: CitySuggestion) => {
    setSelectedCityRef(item.deliveryCityRef);
    setSelectedCityName(item.present);
    onCityChange(item.present);
    onAddressChange('');
    setIsCityOpen(false);
    setBranchHasSearched(false);
    setBranchSuggestions([]);

    // Smoothly open and populate branch helper right after picking a city
    setTimeout(() => {
      branchInputRef.current?.focus();
      setIsBranchOpen(true);
      fetchBranches({
        cityRef: item.deliveryCityRef,
        cityText: item.present,
        query: '',
        kind: branchKind,
      });
    }, 60);
  };

  const handleSelectBranch = (branch: WarehouseSuggestion) => {
    onAddressChange(branch.title);
    setIsBranchOpen(false);
  };

  const handleCityKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isCityOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      setIsCityOpen(true);
      return;
    }
    if (!isCityOpen || citySuggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCityHighlight(prev => (prev + 1) % citySuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCityHighlight(prev => (prev <= 0 ? citySuggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && cityHighlight >= 0 && citySuggestions[cityHighlight]) {
      e.preventDefault();
      handleSelectCity(citySuggestions[cityHighlight]);
    } else if (e.key === 'Escape') {
      setIsCityOpen(false);
    }
  };

  const handleBranchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isBranchOpen && e.key === 'ArrowDown') {
      setIsBranchOpen(true);
      return;
    }
    if (!isBranchOpen || branchSuggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setBranchHighlight(prev => (prev + 1) % branchSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setBranchHighlight(prev => (prev <= 0 ? branchSuggestions.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && branchHighlight >= 0 && branchSuggestions[branchHighlight]) {
      e.preventDefault();
      handleSelectBranch(branchSuggestions[branchHighlight]);
    } else if (e.key === 'Escape') {
      setIsBranchOpen(false);
    }
  };

  const hasCity = city.trim().length >= 2;

  return (
    <div className="space-y-3.5">
      {/* 1. City / Settlement Autocomplete */}
      <div ref={cityContainerRef} className="relative">
        <label className="block text-xs font-bold text-slate-600 dark:text-zinc-400 mb-1.5 uppercase tracking-wider">
          Місто або селище <span className="text-rose-500">*</span>
        </label>

        <div className="relative">
          <MapPin
            size={16}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-zinc-500 pointer-events-none"
          />
          <input
            required
            type="text"
            autoComplete="off"
            placeholder="Почніть вводити місто або село (напр. Київ, Вінниця)..."
            className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700/80 rounded-xl pl-10 pr-16 py-2.5 text-base sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
            value={city}
            onFocus={() => setIsCityOpen(true)}
            onKeyDown={handleCityKeyDown}
            onChange={e => {
              const nextVal = e.target.value;
              onCityChange(nextVal);
              if (nextVal !== selectedCityName) {
                setSelectedCityRef('');
              }
              setIsCityOpen(true);
            }}
          />

          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
            {cityLoading && <Loader2 size={15} className="animate-spin text-blue-600" />}
            {city && (
              <button
                type="button"
                onClick={() => {
                  onCityChange('');
                  onAddressChange('');
                  setSelectedCityRef('');
                  setSelectedCityName('');
                  setBranchSuggestions([]);
                  setCitySuggestions(QUICK_POPULAR_CITIES);
                  setIsCityOpen(true);
                }}
                aria-label="Очистити місто"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 rounded-lg transition-colors cursor-pointer"
              >
                <X size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsCityOpen(prev => !prev)}
              aria-label="Показати список міст"
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 rounded-lg transition-colors cursor-pointer"
            >
              <ChevronDown
                size={15}
                className={`transition-transform ${isCityOpen ? 'rotate-180' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Quick popular cities bar when city is empty */}
        {!city.trim() && (
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            {QUICK_POPULAR_CITIES.slice(0, 6).map(item => (
              <button
                key={item.ref}
                type="button"
                onClick={() => handleSelectCity(item)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 dark:bg-[#222631] dark:hover:bg-blue-950/40 text-xs font-semibold text-slate-700 hover:text-blue-700 dark:text-zinc-300 dark:hover:text-blue-400 border border-slate-200/70 dark:border-zinc-700/70 transition-colors cursor-pointer"
              >
                {item.name}
              </button>
            ))}
          </div>
        )}

        {/* City suggestions dropdown */}
        {isCityOpen && (
          <div className="absolute left-0 right-0 mt-1.5 bg-white dark:bg-[#181b22] border border-slate-200 dark:border-zinc-700 rounded-xl shadow-xl z-40 overflow-hidden">
            <div className="px-3 py-2 bg-slate-50/90 dark:bg-[#111318] border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider">
                {city.trim() ? 'Знайдені населені пункти' : 'Популярні міста України'}
              </span>
              {cityLoading && (
                <span className="text-[11px] text-blue-600 dark:text-blue-400 font-semibold">
                  Пошук...
                </span>
              )}
            </div>

            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800/80">
              {citySuggestions.length > 0 ? (
                citySuggestions.map((item, idx) => {
                  const isSelected = selectedCityRef && selectedCityRef === item.deliveryCityRef;
                  const isHighlighted = idx === cityHighlight;
                  return (
                    <button
                      key={`${item.ref}-${idx}`}
                      type="button"
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => handleSelectCity(item)}
                      onMouseEnter={() => setCityHighlight(idx)}
                      className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isHighlighted
                          ? 'bg-blue-50/80 dark:bg-blue-950/40'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-800/60'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate flex items-center gap-1.5">
                          <span>{item.present}</span>
                          {isSelected && <Check size={14} className="text-blue-600 shrink-0" />}
                        </div>
                        {item.region && (
                          <div className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                            {item.region} р-н, {item.area} обл.
                          </div>
                        )}
                      </div>
                      {deliveryMethod === 'nova_poshta' && item.warehousesCount > 0 && (
                        <span className="text-[11px] font-semibold text-slate-400 dark:text-zinc-500 shrink-0 tabular-nums">
                          {item.warehousesCount.toLocaleString('uk-UA')} відд.
                        </span>
                      )}
                    </button>
                  );
                })
              ) : (
                <div className="px-4 py-4 text-xs text-slate-500 dark:text-zinc-400 text-center">
                  {cityLoading
                    ? 'Шукаємо населені пункти...'
                    : 'Нічого не знайдено. Перевірте назву або введіть місто вручну.'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 2. Branch / Postomat / Ukrposhta Autocomplete */}
      <div ref={branchContainerRef} className="relative">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          <label className="block text-xs font-bold text-slate-600 dark:text-zinc-400 uppercase tracking-wider">
            {deliveryMethod === 'nova_poshta'
              ? 'Відділення, поштомат або адреса'
              : 'Відділення Укрпошти, індекс або адреса'}{' '}
            <span className="text-rose-500">*</span>
          </label>

          {/* Nova Poshta quick type filter */}
          {deliveryMethod === 'nova_poshta' && hasCity && (
            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#111318] border border-slate-200/70 dark:border-zinc-800">
              {(
                [
                  { id: 'all', label: 'Усі' },
                  { id: 'branch', label: 'Відділення' },
                  { id: 'postomat', label: 'Поштомати' },
                ] as const
              ).map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setBranchKind(tab.id);
                    setIsBranchOpen(true);
                  }}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                    branchKind === tab.id
                      ? 'bg-white dark:bg-[#222631] text-blue-600 dark:text-blue-400 shadow-2xs'
                      : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="relative">
          <Search
            size={16}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-zinc-500 pointer-events-none"
          />
          <input
            ref={branchInputRef}
            required
            type="text"
            autoComplete="off"
            placeholder={
              !hasCity
                ? 'Спочатку оберіть місто вище або введіть адресу вручну'
                : deliveryMethod === 'nova_poshta'
                  ? 'Введіть № відділення, вулицю або оберіть зі списку...'
                  : 'Введіть поштовий індекс (напр. 01001) або вулицю...'
            }
            className="w-full min-h-[44px] bg-slate-50 dark:bg-[#111318] border border-slate-200 dark:border-zinc-700/80 rounded-xl pl-10 pr-16 py-2.5 text-base sm:text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500 transition-all"
            value={address}
            onFocus={() => {
              if (hasCity) setIsBranchOpen(true);
            }}
            onKeyDown={handleBranchKeyDown}
            onChange={e => {
              onAddressChange(e.target.value);
              if (hasCity) setIsBranchOpen(true);
            }}
          />

          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
            {branchLoading && <Loader2 size={15} className="animate-spin text-blue-600" />}
            {address && (
              <button
                type="button"
                onClick={() => {
                  onAddressChange('');
                  if (hasCity) {
                    setIsBranchOpen(true);
                    branchInputRef.current?.focus();
                  }
                }}
                aria-label="Очистити відділення"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 rounded-lg transition-colors cursor-pointer"
              >
                <X size={15} />
              </button>
            )}
            {hasCity && (
              <button
                type="button"
                onClick={() => setIsBranchOpen(prev => !prev)}
                aria-label="Показати відділення"
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 rounded-lg transition-colors cursor-pointer"
              >
                <ChevronDown
                  size={15}
                  className={`transition-transform ${isBranchOpen ? 'rotate-180' : ''}`}
                />
              </button>
            )}
          </div>
        </div>

        {/* Branch / Postomat suggestions dropdown */}
        {isBranchOpen && hasCity && (
          <div className="absolute left-0 right-0 mt-1.5 bg-white dark:bg-[#181b22] border border-slate-200 dark:border-zinc-700 rounded-xl shadow-xl z-40 overflow-hidden">
            <div className="px-3 py-2 bg-slate-50/90 dark:bg-[#111318] border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 uppercase tracking-wider truncate">
                {deliveryMethod === 'nova_poshta'
                  ? `Нова Пошта · ${city.split(',')[0]}`
                  : `Укрпошта · ${city.split(',')[0]}`}
              </span>
              {branchLoading ? (
                <span className="text-[11px] text-blue-600 dark:text-blue-400 font-semibold shrink-0">
                  Завантаження...
                </span>
              ) : (
                <span className="text-[11px] text-slate-400 dark:text-zinc-500 shrink-0 tabular-nums">
                  {branchSuggestions.length} варіантів
                </span>
              )}
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800/80">
              {branchSuggestions.length > 0 ? (
                branchSuggestions.map((item, idx) => {
                  const isHighlighted = idx === branchHighlight;
                  const isSelected = address === item.title;
                  return (
                    <button
                      key={`${item.id}-${idx}`}
                      type="button"
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => handleSelectBranch(item)}
                      onMouseEnter={() => setBranchHighlight(idx)}
                      className={`w-full px-3.5 py-2.5 text-left flex items-start gap-2.5 transition-colors cursor-pointer ${
                        isHighlighted
                          ? 'bg-blue-50/80 dark:bg-blue-950/40'
                          : 'hover:bg-slate-50 dark:hover:bg-zinc-800/60'
                      }`}
                    >
                      <div
                        className={`mt-0.5 w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                          item.kind === 'postomat'
                            ? 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400'
                            : item.kind === 'ukrposhta'
                              ? 'bg-amber-50 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400'
                              : 'bg-rose-50 text-rose-600 dark:bg-rose-950/50 dark:text-rose-400'
                        }`}
                      >
                        {item.kind === 'postomat' ? (
                          <Package size={15} />
                        ) : item.kind === 'ukrposhta' ? (
                          <Mail size={15} />
                        ) : (
                          <Building2 size={15} />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white leading-snug flex items-center gap-1.5">
                          <span className="break-words">{item.title}</span>
                          {isSelected && <Check size={14} className="text-blue-600 shrink-0" />}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-0.5">
                          {item.kind === 'postomat' && (
                            <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                              Поштомат
                            </span>
                          )}
                          {item.maxWeight && item.maxWeight > 0 && (
                            <span className="text-[11px] text-slate-400 dark:text-zinc-500">
                              до {item.maxWeight} кг
                            </span>
                          )}
                          {item.postcode && (
                            <span className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                              Індекс {item.postcode}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              ) : (
                <div className="px-4 py-5 text-xs text-slate-500 dark:text-zinc-400 text-center space-y-1">
                  {branchLoading ? (
                    <div className="flex items-center justify-center gap-2">
                      <Loader2 size={14} className="animate-spin text-blue-600" />
                      <span>Шукаємо відділення...</span>
                    </div>
                  ) : branchHasSearched ? (
                    <>
                      <div className="font-semibold text-slate-700 dark:text-zinc-300">
                        Відділень за цим запитом не знайдено
                      </div>
                      <div>
                        Ви можете залишити введену адресу вручну — менеджер уточнить деталі доставки.
                      </div>
                    </>
                  ) : (
                    <div>Почніть вводити номер відділення або назву вулиці</div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        <p className="text-[11px] text-slate-400 dark:text-zinc-500 mt-1">
          {deliveryMethod === 'nova_poshta'
            ? 'Почніть вводити номер (напр. 12) або вулицю — помічник підкаже доступні відділення та поштомати. Також можна вказати адресу кур’єру вручну.'
            : 'Оберіть відділення Укрпошти зі списку за назвою вулиці чи індексом, або вкажіть точну адресу вручну.'}
        </p>
      </div>
    </div>
  );
};
