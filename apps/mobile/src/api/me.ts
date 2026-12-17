import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";

export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => apiFetch<{ id: string; email: string }>("/api/v1/auth/me") });
