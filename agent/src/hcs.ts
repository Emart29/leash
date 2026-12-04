import { AccountId, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction, type Client } from "@hashgraph/sdk";
// gRPC-web over HTTPS (port 443): works where raw gRPC to the consensus nodes is blocked by a proxy or firewall.
// @ts-expect-error the SDK ships WebClient without a package export
import WebClient from "../node_modules/@hashgraph/sdk/lib/client/WebClient.js";
import { deployment, env } from "./config.js";

/// The agent pays for its own audit log: it is the HCS operator, with the same ECDSA key it trades with.
export function agentClient(): Client {
  const key = PrivateKey.fromStringECDSA(env.agentKey().replace(/^0x/, ""));
  return (WebClient.forTestnet() as Client).setOperator(AccountId.fromString(deployment.agentAccountId), key);
}

export async function createDecisionTopic(): Promise<string> {
  const client = agentClient();
  const key = PrivateKey.fromStringECDSA(env.agentKey().replace(/^0x/, ""));
  const tx = await new TopicCreateTransaction()
    .setTopicMemo("Leash: decision log of the Leash DeFi agent")
    .setSubmitKey(key.publicKey) // only the agent can write; anyone can read
    .execute(client);
  const receipt = await tx.getReceipt(client);
  client.close();
  return receipt.topicId!.toString();
}

/// Publishes one message (a JSON record) to the decision topic. Returns the consensus sequence number and timestamp.
export async function publishMessage(message: string): Promise<{ sequence: number; consensusAt: string; transactionId: string }> {
  const client = agentClient();
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(env.topicId())
    .setMessage(message)
    .execute(client);
  const receipt = await tx.getReceipt(client);
  const rec = await tx.getRecord(client);
  client.close();
  return {
    sequence: Number(receipt.topicSequenceNumber),
    consensusAt: rec.consensusTimestamp.toDate().toISOString(),
    transactionId: tx.transactionId.toString(),
  };
}
