export type Block =
  | { type: 'heading'; page: number | null; text: string }
  | { type: 'text'; page: number | null; text: string }
  | {
      type: 'table';
      page: number | null;
      /** The lines just above the table. Units ("in thousands") usually live here. */
      caption: string;
      header: string[] | null;
      rows: string[][];
      /** True when the header was carried over from the previous page. */
      continued?: boolean;
    };

export type TableBlock = Extract<Block, { type: 'table' }>;

export type Parsed = {
  blocks: Block[];
  pageCount: number | null;
  warnings: string[];
};

/** A problem with the file that we can explain to the person who uploaded it. */
export class UnreadableFile extends Error {}
