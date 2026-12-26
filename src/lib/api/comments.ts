import { api } from './client';
import type { HistoryEntry } from './types';

export async function getStoryComments(storyId: number): Promise<HistoryEntry[]> {
	const history = await api.get<HistoryEntry[]>(`/history/userstory/${storyId}`);
	// Filter to only entries that have a comment
	return history.filter(entry => entry.comment && entry.comment.trim().length > 0);
}

/** Taiga lets the author (or a project admin) rewrite a comment; the old text stays in Taiga's history. */
export async function editStoryComment(storyId: number, commentId: string, comment: string): Promise<void> {
	await api.post(`/history/userstory/${storyId}/edit_comment?id=${encodeURIComponent(commentId)}`, { comment });
}
