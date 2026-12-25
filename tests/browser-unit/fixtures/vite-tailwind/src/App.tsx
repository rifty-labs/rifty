import { useState } from 'react'

function App() {
  const [count, setCount] = useState(0)
  return (
    <main className="prose mt-[13px]">
      <h1 className="text-red-500">Tailwind</h1>
      <button onClick={() => setCount((count) => count + 1)}>Count is {count}</button>
    </main>
  )
}

export default App
