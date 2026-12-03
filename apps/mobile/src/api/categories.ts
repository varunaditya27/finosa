import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { categoryFromJson, type CategoryJson } from "./mappers";

export const useCategories = () =>
  useQuery({
    queryKey: ["categories"],
    queryFn: async () => (await apiFetch<CategoryJson[]>("/api/v1/categories")).map(categoryFromJson),
    // Categories only change when the person edits them, which the app cannot do yet.
    staleTime: Infinity,
  });
