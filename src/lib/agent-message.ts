/** The message an owner signs in Phantom to withdraw an agent deposit. Client and server build it from the same parts. */
export function withdrawMessage(owner: string, pool: { name: string; address: string }, signedAt: string) {
  return `Ranger: withdraw my ${pool.name} deposit to ${owner}\nPool: ${pool.address}\nSigned at: ${signedAt}`;
}
