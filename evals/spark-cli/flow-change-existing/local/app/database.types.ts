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
      tasks: {
        Row: {
          done: boolean;
          id: string;
          title: string;
          updated_at: string;
          user_id: string;
        };
        Insert: {
          done?: boolean;
          id?: string;
          title: string;
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          done?: boolean;
          id?: string;
          title?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      [_ in never]: never;
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
