type SaleItemDescriptionFields = {
  productMode?: string | null;
  description?: string | null;
  details?: string | null;
};

export function formatSaleItemDescription(item: SaleItemDescriptionFields) {
  const description = item.description?.trim() || "Sem descrição";
  if (item.productMode) {
    return `${item.productMode} | ${item.details?.trim() || description}`;
  }

  return item.details ? `${description} | ${item.details}` : description;
}
