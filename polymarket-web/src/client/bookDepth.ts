export interface BookOutcome {
  name: string;
  assetId: string;
}

export interface PriceLevelView {
  price: number;
  size: number;
}

export interface BookDepthSource {
  asks?: PriceLevelView[];
  bids?: PriceLevelView[];
}

export interface BookDepthRows {
  asks: PriceLevelView[];
  bids: PriceLevelView[];
}

export interface OutcomeBookColumn<TBook extends BookDepthSource> {
  outcome: BookOutcome;
  book?: TBook;
  depth: BookDepthRows;
}

export function depthRowsForBook(book: BookDepthSource | undefined, visibleLevels = 8): BookDepthRows {
  return {
    asks: [...(book?.asks ?? [])].slice(0, visibleLevels).reverse(),
    bids: [...(book?.bids ?? [])].slice(0, visibleLevels)
  };
}

export function outcomeBookColumns<TBook extends BookDepthSource>(
  outcomes: BookOutcome[],
  books: Record<string, TBook>,
  visibleLevels = 8
): OutcomeBookColumn<TBook>[] {
  return outcomes.slice(0, 2).map((outcome) => {
    const book = books[outcome.assetId];
    return {
      outcome,
      book,
      depth: depthRowsForBook(book, visibleLevels)
    };
  });
}
