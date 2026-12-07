export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      members: {
        Row: {
          id: number;
          email: string;
          full_name: string | null;
        };
        Insert: {
          id: number;
          email: string;
          full_name?: string | null;
        };
        Update: {
          id?: number;
          email?: string;
          full_name?: string | null;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
