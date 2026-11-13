import { NextResponse } from "next/server";
import { successResponse } from "@/lib/api-contract";
import { prisma } from "@/lib/prisma";
import { getRequestUserId } from "@/lib/server/auth-service";

export const GET = async (request: Request) => {
  const userId = await getRequestUserId(request);
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, locale: true, theme: true },
  });
  return NextResponse.json(successResponse({ user, isAnonymous: userId.startsWith("anon_") }));
};
