"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "next-themes";
import { type ReactNode, useState } from "react";

import { AccountSwitchGate } from "@/components/auth/account-switch-gate";
import { Toaster } from "@/components/ui/sonner";
import { ApiError } from "@/lib/api/client";
import { SessionProvider } from "@/lib/session-context";

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Only idempotent reads are retried, and never for client errors (research R19).
        retry: (failureCount, error) =>
          failureCount < 2 &&
          error instanceof ApiError &&
          (error.kind === "network" || error.kind === "service"),
      },
      mutations: { retry: false }, // writes are never retried automatically
    },
  });
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(makeQueryClient);
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>
          <AccountSwitchGate>{children}</AccountSwitchGate>
          <Toaster richColors closeButton position="bottom-right" />
        </SessionProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
