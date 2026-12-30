import { format } from "date-fns";

export const localDateKey = (date = new Date()) => format(date, "yyyy-MM-dd");

export const isHomeworkPastDue = (dueDate: string, today = localDateKey()) => dueDate < today;

export const isUpcomingHomework = (
  homework: { completed?: boolean | null; due_date: string },
  today = localDateKey(),
) => !homework.completed && !isHomeworkPastDue(homework.due_date, today);
