import { createHash } from "node:crypto";

export interface MerkleProofStep {
  position: "left" | "right";
  hash: string;
}

export interface MerkleProof {
  leafIndex: number;
  leafHash: string;
  root: string;
  steps: MerkleProofStep[];
}

/**
 * Domain-separated SHA-256 leaf hash (0x00 || payload) preventing second-preimage attacks.
 */
export function merkleLeafHash(payload: string): string {
  return createHash("sha256")
    .update(Buffer.from([0x00]))
    .update(payload, "utf8")
    .digest("hex");
}

/**
 * Domain-separated SHA-256 internal node hash (0x01 || left || right).
 */
export function merkleNodeHash(leftHex: string, rightHex: string): string {
  return createHash("sha256")
    .update(Buffer.from([0x01]))
    .update(Buffer.from(leftHex, "hex"))
    .update(Buffer.from(rightHex, "hex"))
    .digest("hex");
}

export function computeMerkleRoot(leafHashes: string[]): string {
  if (leafHashes.length === 0) {
    return createHash("sha256").update("EMPTY_MERKLE_TREE", "utf8").digest("hex");
  }
  let level = [...leafHashes];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1] ?? left;
      next.push(merkleNodeHash(left, right));
    }
    level = next;
  }
  return level[0]!;
}

export function buildMerkleProof(leafHashes: string[], leafIndex: number): MerkleProof {
  if (!Number.isSafeInteger(leafIndex) || leafIndex < 0 || leafIndex >= leafHashes.length) {
    throw new RangeError("Merkle leafIndex out of range");
  }
  const steps: MerkleProofStep[] = [];
  let level = [...leafHashes];
  let idx = leafIndex;

  while (level.length > 1) {
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    const siblingHash = level[siblingIdx] ?? level[idx]!;
    steps.push({
      position: isRight ? "left" : "right",
      hash: siblingHash,
    });

    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1] ?? left;
      next.push(merkleNodeHash(left, right));
    }
    level = next;
    idx = Math.floor(idx / 2);
  }

  return {
    leafIndex,
    leafHash: leafHashes[leafIndex]!,
    root: level[0]!,
    steps,
  };
}

export function verifyMerkleProof(proof: MerkleProof): boolean {
  const validHash = (hash: string) => /^[a-f0-9]{64}$/.test(hash);
  if (!validHash(proof.root) || !validHash(proof.leafHash) ||
      !Number.isSafeInteger(proof.leafIndex) || proof.leafIndex < 0) return false;
  let current = proof.leafHash;
  let index = proof.leafIndex;
  for (const step of proof.steps) {
    if (!validHash(step.hash) || step.position !== (index % 2 ? "left" : "right")) return false;
    index = Math.floor(index / 2);
    current =
      step.position === "left"
        ? merkleNodeHash(step.hash, current)
        : merkleNodeHash(current, step.hash);
  }
  return index === 0 && current === proof.root;
}
