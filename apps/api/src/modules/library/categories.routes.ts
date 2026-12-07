import { Router } from "express";
import { Prisma, prisma } from "@spectado/database";
import {
  ALL_CATEGORY_NAME,
  CategorySchema,
  CreateCategoryRequestSchema,
  UpdateCategoryRequestSchema,
} from "@spectado/shared-types";
import { allow, authOnly } from "../../middleware/routeAccess.js";

export const categoriesRoutes = Router();

categoriesRoutes.get("/", authOnly(), async (_req, res) => {
  const categories = await prisma.category.findMany({ orderBy: { name: "asc" } });
  res.json(categories.map((c) => CategorySchema.parse(c)));
});

categoriesRoutes.post("/", allow("library.categories.manage"), async (req, res) => {
  const parsed = CreateCategoryRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  try {
    const category = await prisma.category.create({ data: { name: parsed.data.name } });
    res.status(201).json(CategorySchema.parse(category));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      res.status(409).json({ error: `category "${parsed.data.name}" already exists` });
      return;
    }
    throw err;
  }
});

categoriesRoutes.patch("/:id", allow("library.categories.manage"), async (req, res) => {
  const parsed = UpdateCategoryRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid request", details: parsed.error.issues });
    return;
  }

  const category = await prisma.category.findUnique({ where: { id: req.params.id } });
  if (!category) {
    res.status(404).json({ error: "category not found" });
    return;
  }

  if (category.name === ALL_CATEGORY_NAME) {
    res.status(400).json({ error: `the "${ALL_CATEGORY_NAME}" category cannot be renamed` });
    return;
  }

  try {
    const updated = await prisma.category.update({
      where: { id: category.id },
      data: { name: parsed.data.name },
    });
    res.json(CategorySchema.parse(updated));
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      res.status(409).json({ error: `category "${parsed.data.name}" already exists` });
      return;
    }
    throw err;
  }
});

categoriesRoutes.delete("/:id", allow("library.categories.manage"), async (req, res) => {
  const category = await prisma.category.findUnique({ where: { id: req.params.id } });
  if (!category) {
    res.status(404).json({ error: "category not found" });
    return;
  }

  if (category.name === ALL_CATEGORY_NAME) {
    res.status(400).json({ error: `the "${ALL_CATEGORY_NAME}" category cannot be deleted` });
    return;
  }

  // ClockWheelStep.categoryId is ON DELETE SET NULL and null means "all categories" -- deleting a
  // category a step filters on would silently widen that step to any song/jingle on air.
  const step = await prisma.clockWheelStep.findFirst({
    where: { categoryId: category.id },
    select: { clockWheel: { select: { name: true } } },
  });
  if (step) {
    res.status(409).json({
      error: `category "${category.name}" is still used by clock wheel "${step.clockWheel.name}" -- change that step first`,
    });
    return;
  }

  await prisma.category.delete({ where: { id: category.id } });
  res.status(204).send();
});
