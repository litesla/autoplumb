import React, { createContext, useContext, useState, useEffect } from 'react';
import { getCatalogFacets } from '../lib/supabaseClient';

type ShopMode = 'auto' | 'plumbing';

export interface CategoryFacet {
  name: string;
  count: number;
}

interface ShopContextType {
  mode: ShopMode;
  setMode: (mode: ShopMode) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  selectedCategory: string | null;
  setSelectedCategory: (category: string | null) => void;
  priceRange: [number, number];
  setPriceRange: (range: [number, number]) => void;
  selectedBrands: string[];
  setSelectedBrands: (brands: string[]) => void;
  availableCategories: CategoryFacet[];
  availableBrands: string[];
  resetFilters: () => void;
}

const ShopContext = createContext<ShopContextType | undefined>(undefined);

function readInitialModeFromUrlOrStorage(): ShopMode {
  if (typeof window !== 'undefined') {
    try {
      const params = new URLSearchParams(window.location.search);
      const urlMode = params.get('mode');
      if (urlMode === 'auto' || urlMode === 'plumbing') return urlMode;
    } catch {}
    try {
      const saved = localStorage.getItem('shopMode');
      if (saved === 'auto' || saved === 'plumbing') return saved;
    } catch {}
  }
  return 'auto';
}

function readInitialCategoryFromUrl(): string | null {
  if (typeof window !== 'undefined') {
    try {
      const cat = new URLSearchParams(window.location.search).get('category')?.trim();
      return cat || null;
    } catch {}
  }
  return null;
}

export const ShopProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setMode] = useState<ShopMode>(readInitialModeFromUrlOrStorage);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string | null>(readInitialCategoryFromUrl);
  const [priceRange, setPriceRange] = useState<[number, number]>([0, 50000]);
  const [selectedBrands, setSelectedBrands] = useState<string[]>([]);
  const [availableCategories, setAvailableCategories] = useState<CategoryFacet[]>([]);
  const [availableBrands, setAvailableBrands] = useState<string[]>([]);

  useEffect(() => {
    try {
      localStorage.setItem('shopMode', mode);
    } catch {}
  }, [mode]);

  useEffect(() => {
    let cancelled = false;
    getCatalogFacets(mode)
      .then((facets) => {
        if (cancelled) return;
        setAvailableCategories(facets.categories);
        setAvailableBrands(facets.brands);
      })
      .catch(() => {
        if (!cancelled) {
          setAvailableCategories([]);
          setAvailableBrands([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  const resetFilters = () => {
    setSearchQuery('');
    setSelectedCategory(null);
    setPriceRange([0, 50000]);
    setSelectedBrands([]);
  };

  return (
    <ShopContext.Provider value={{ 
      mode, 
      setMode, 
      searchQuery, 
      setSearchQuery, 
      selectedCategory, 
      setSelectedCategory,
      priceRange,
      setPriceRange,
      selectedBrands,
      setSelectedBrands,
      availableCategories,
      availableBrands,
      resetFilters
    }}>
      {children}
    </ShopContext.Provider>
  );
};

export const useShop = () => {
  const context = useContext(ShopContext);
  if (!context) throw new Error('useShop must be used within ShopProvider');
  return context;
};
