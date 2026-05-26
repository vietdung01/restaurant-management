import { DishStatus, OrderStatus } from '@/constants/type'
import { Prisma } from '@prisma/client'

type CreateOrderItemParams = {
  tx: Prisma.TransactionClient
  dishId: number
  quantity: number
  guestId: number
  tableNumber: number
  orderHandlerId: number | null
}

export const doesOrderAffectDishQuantity = (status: string) => status !== OrderStatus.Rejected

export const increaseDishQuantity = async (tx: Prisma.TransactionClient, dishId: number | null, quantity: number) => {
  if (dishId === null || quantity <= 0) {
    return
  }

  const dish = await tx.dish.findUnique({
    where: {
      id: dishId
    }
  })

  if (!dish) {
    return
  }

  await tx.dish.update({
    where: {
      id: dish.id
    },
    data: {
      quantity: {
        increment: quantity
      },
      ...(dish.status === DishStatus.Unavailable && dish.quantity === 0 ? { status: DishStatus.Available } : {})
    }
  })
}

export const decreaseDishQuantity = async (tx: Prisma.TransactionClient, dishId: number, quantity: number) => {
  if (quantity <= 0) {
    return
  }

  const dish = await tx.dish.findUniqueOrThrow({
    where: {
      id: dishId
    }
  })

  if (dish.status === DishStatus.Unavailable) {
    throw new Error(`Món ${dish.name} đã hết`)
  }

  if (dish.status === DishStatus.Hidden) {
    throw new Error(`Món ${dish.name} không thể đặt`)
  }

  if (dish.quantity < quantity) {
    throw new Error(`Món ${dish.name} chỉ còn ${dish.quantity}, không đủ ${quantity} phần`)
  }

  const updateDishResult = await tx.dish.updateMany({
    where: {
      id: dish.id,
      quantity: {
        gte: quantity
      }
    },
    data: {
      quantity: {
        decrement: quantity
      }
    }
  })

  if (updateDishResult.count === 0) {
    throw new Error(`Món ${dish.name} không đủ số lượng để đặt`)
  }

  if (dish.quantity === quantity) {
    await tx.dish.update({
      where: {
        id: dish.id
      },
      data: {
        status: DishStatus.Unavailable
      }
    })
  }
}

export const createOrderItem = async ({
  tx,
  dishId,
  quantity,
  guestId,
  tableNumber,
  orderHandlerId
}: CreateOrderItemParams) => {
  const dish = await tx.dish.findUniqueOrThrow({
    where: {
      id: dishId
    }
  })

  const dishSnapshot = await tx.dishSnapshot.create({
    data: {
      description: dish.description,
      image: dish.image,
      name: dish.name,
      price: dish.price,
      dishId: dish.id,
      status: dish.status
    }
  })

  await decreaseDishQuantity(tx, dishId, quantity)

  return tx.order.create({
    data: {
      dishSnapshotId: dishSnapshot.id,
      guestId,
      quantity,
      tableNumber,
      orderHandlerId,
      status: OrderStatus.Pending
    },
    include: {
      dishSnapshot: true,
      guest: true,
      orderHandler: true
    }
  })
}
