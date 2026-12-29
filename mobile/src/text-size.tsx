import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import * as SecureStore from "expo-secure-store";

export type TextSizeMode = "standard" | "large";

const STORAGE_KEY = "mc-text-size";

type TextSizeContextValue = {
  textSize: TextSizeMode;
  scale: number;
  setTextSize: (next: TextSizeMode) => void;
  resetTextSize: () => void;
};

const TextSizeContext = createContext<TextSizeContextValue>({
  textSize: "standard",
  scale: 1,
  setTextSize: () => undefined,
  resetTextSize: () => undefined,
});

export function TextSizeProvider({ children }: { children: ReactNode }) {
  const [textSize, setState] = useState<TextSizeMode>("standard");

  useEffect(() => {
    SecureStore.getItemAsync(STORAGE_KEY)
      .then((value) => {
        if (value === "large" || value === "standard") setState(value);
      })
      .catch(() => undefined);
  }, []);

  const setTextSize = useCallback((next: TextSizeMode) => {
    setState(next);
    void SecureStore.setItemAsync(STORAGE_KEY, next).catch(() => undefined);
  }, []);

  const resetTextSize = useCallback(() => {
    setState("standard");
    void SecureStore.deleteItemAsync(STORAGE_KEY).catch(() => undefined);
  }, []);

  return (
    <TextSizeContext.Provider
      value={{
        textSize,
        scale: textSize === "large" ? 1.15 : 1,
        setTextSize,
        resetTextSize,
      }}
    >
      {children}
    </TextSizeContext.Provider>
  );
}

export function useTextSize(): TextSizeContextValue {
  return useContext(TextSizeContext);
}
