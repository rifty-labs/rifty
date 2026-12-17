import { create } from 'zustand';

export interface Task {
  readonly id: string;
  readonly title: string;
  readonly done: boolean;
  readonly createdAt: number;
}

export type Filter = 'all' | 'open' | 'done';

interface TaskStore {
  readonly tasks: readonly Task[];
  readonly filter: Filter;
  add(title: string): void;
  toggle(id: string): void;
  setFilter(filter: Filter): void;
}

export const useTasks = create<TaskStore>((set) => ({
  tasks: [],
  filter: 'all',
  add: (title) =>
    set(({ tasks }) => ({
      tasks: [...tasks, { id: crypto.randomUUID(), title, done: false, createdAt: Date.now() }],
    })),
  toggle: (id) =>
    set(({ tasks }) => ({
      tasks: tasks.map((task) => (task.id === id ? { ...task, done: !task.done } : task)),
    })),
  setFilter: (filter) => set({ filter }),
}));
