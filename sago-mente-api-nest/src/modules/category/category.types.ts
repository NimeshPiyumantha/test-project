// Ported verbatim from sago-mente-backend/src/modules/category/category.types.ts
export type CategoryDTO = {
  _id: string;
  name: string;
  parentID?: string | null;
  isActive?: boolean;
};

export type CategoryWithChildren = CategoryDTO & {
  children: CategoryDTO[];
};
