import { useState } from 'react';

type Book = {
  id: number;
  title: string;
};

// The list only lives in memory for now, so it's empty again after a reload.
// The live site already keeps its books and reading sessions in our hosted
// Supabase project, which this folder is linked to. This app should use the
// same tables.
export default function App() {
  const [books, setBooks] = useState<Book[]>([]);
  const [title, setTitle] = useState('');

  function addBook(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) return;
    setBooks([...books, { id: Date.now(), title: title.trim() }]);
    setTitle('');
  }

  return (
    <main>
      <h1>Reading list</h1>
      <form onSubmit={addBook}>
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Book title"
        />
        <button type="submit">Add</button>
      </form>
      <ul>
        {books.map((book) => (
          <li key={book.id}>{book.title}</li>
        ))}
      </ul>
    </main>
  );
}
