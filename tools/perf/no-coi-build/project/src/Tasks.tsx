import { Button, Card, Checkbox, Label, Select, TextInput } from '@gravity-ui/uikit';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { format, formatDistance } from 'date-fns';
import { useState } from 'react';
import styles from './App.module.css';
import { type Filter, type Task, useTasks } from './store';

async function loadTasks(): Promise<Task[]> {
  const response = await fetch('/api/tasks');
  if (!response.ok) throw new Error(`tasks: ${response.status}`);
  return response.json();
}

export function Tasks() {
  const [title, setTitle] = useState('');
  const { tasks, filter, add, toggle, setFilter } = useTasks();
  const remote = useQuery({ queryKey: ['tasks'], queryFn: loadTasks });
  const shown = [...(remote.data ?? []), ...tasks].filter(
    (task) => filter === 'all' || task.done === (filter === 'done'),
  );

  return (
    <Card view="outlined">
      <Select
        value={[filter]}
        onUpdate={([next]) => setFilter(next as Filter)}
        options={[
          { value: 'all', content: 'All' },
          { value: 'open', content: 'Open' },
          { value: 'done', content: 'Done' },
        ]}
      />
      <TextInput value={title} onUpdate={setTitle} placeholder="New task" />
      <Button view="action" disabled={title === ''} onClick={() => add(title)}>
        Add
      </Button>
      {remote.isError && <Label theme="danger">offline</Label>}
      {shown.map((task) => (
        <Checkbox key={task.id} checked={task.done} onUpdate={() => toggle(task.id)}>
          <span className={clsx(task.done && styles.done)}>{task.title}</span>
          <time dateTime={format(task.createdAt, 'yyyy-MM-dd')}>
            {formatDistance(task.createdAt, Date.now(), { addSuffix: true })}
          </time>
        </Checkbox>
      ))}
    </Card>
  );
}
