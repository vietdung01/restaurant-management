import { DishStatus, OrderStatus, TableStatus } from '@/constants/type'
import prisma from '@/database'
import { CreateOrdersBodyType, UpdateOrderBodyType } from '@/schemaValidations/order.schema'
import { createOrderItem, decreaseDishQuantity, doesOrderAffectDishQuantity, increaseDishQuantity } from '@/utils/order'

export const createOrdersController = async (orderHandlerId: number, body: CreateOrdersBodyType) => {
  const { guestId, orders } = body
  const guest = await prisma.guest.findUniqueOrThrow({
    where: {
      id: guestId
    }
  })
  if (guest.tableNumber === null) {
    throw new Error('Bàn gắn liền với khách hàng này đã bị xóa, vui lòng chọn khách hàng khác!')
  }
  const table = await prisma.table.findUniqueOrThrow({
    where: {
      number: guest.tableNumber
    }
  })
  if (table.status === TableStatus.Hidden) {
    throw new Error(`Bàn ${table.number} gắn liền với khách hàng đã bị ẩn, vui lòng chọn khách hàng khác!`)
  }

  const tableNumber = guest.tableNumber

  const [ordersRecord, socketRecord] = await Promise.all([
    prisma.$transaction(async (tx) => {
      const ordersRecord = []
      for (const order of orders) {
        const orderRecord = await createOrderItem({
          tx,
          dishId: order.dishId,
          quantity: order.quantity,
          guestId,
          tableNumber,
          orderHandlerId
        })
        type OrderRecord = typeof orderRecord
        ordersRecord.push(
          orderRecord as OrderRecord & {
            status: (typeof OrderStatus)[keyof typeof OrderStatus]
            dishSnapshot: OrderRecord['dishSnapshot'] & {
              status: (typeof DishStatus)[keyof typeof DishStatus]
            }
          }
        )
      }
      return ordersRecord
    }),
    prisma.socket.findUnique({
      where: {
        guestId: body.guestId
      }
    })
  ])
  return {
    orders: ordersRecord,
    socketId: socketRecord?.socketId
  }
}

export const getOrdersController = async ({ fromDate, toDate }: { fromDate?: Date; toDate?: Date }) => {
  const orders = await prisma.order.findMany({
    include: {
      dishSnapshot: true,
      orderHandler: true,
      guest: true
    },
    orderBy: {
      createdAt: 'desc'
    },
    where: {
      createdAt: {
        gte: fromDate,
        lte: toDate
      }
    }
  })
  return orders
}

// Controller thanh toán các hóa đơn dựa trên guestId
export const payOrdersController = async ({ guestId, orderHandlerId }: { guestId: number; orderHandlerId: number }) => {
  const orders = await prisma.order.findMany({
    where: {
      guestId,
      status: {
        in: [OrderStatus.Pending, OrderStatus.Processing, OrderStatus.Delivered]
      }
    }
  })
  if (orders.length === 0) {
    throw new Error('Không có hóa đơn nào cần thanh toán')
  }

  // Lấy thông tin guest để biết tableNumber
  const guest = await prisma.guest.findUniqueOrThrow({
    where: {
      id: guestId
    }
  })

  await prisma.$transaction(async (tx) => {
    const orderIds = orders.map((order) => order.id)
    const updatedOrders = await tx.order.updateMany({
      where: {
        id: {
          in: orderIds
        }
      },
      data: {
        status: OrderStatus.Paid,
        orderHandlerId
      }
    })

    // Cập nhật trạng thái bàn về Available sau khi thanh toán hoàn tất
    if (guest.tableNumber !== null) {
      await tx.table.update({
        where: {
          number: guest.tableNumber
        },
        data: {
          status: TableStatus.Available
        }
      })
    }

    return updatedOrders
  })
  const [ordersResult, sockerRecord] = await Promise.all([
    prisma.order.findMany({
      where: {
        id: {
          in: orders.map((order) => order.id)
        }
      },
      include: {
        dishSnapshot: true,
        orderHandler: true,
        guest: true
      },
      orderBy: {
        createdAt: 'desc'
      }
    }),
    prisma.socket.findUnique({
      where: {
        guestId
      }
    })
  ])
  return {
    orders: ordersResult,
    socketId: sockerRecord?.socketId
  }
}

export const getOrderDetailController = (orderId: number) => {
  return prisma.order.findUniqueOrThrow({
    where: {
      id: orderId
    },
    include: {
      dishSnapshot: true,
      orderHandler: true,
      guest: true,
      table: true
    }
  })
}

export const updateOrderController = async (
  orderId: number,
  body: UpdateOrderBodyType & { orderHandlerId: number }
) => {
  const { status, dishId, quantity, orderHandlerId } = body
  const result = await prisma.$transaction(async (tx) => {
    const order = await prisma.order.findUniqueOrThrow({
      where: {
        id: orderId
      },
      include: {
        dishSnapshot: true
      }
    })
    const oldDishId = order.dishSnapshot.dishId
    const oldOrderAffectsDishQuantity = doesOrderAffectDishQuantity(order.status)
    const newOrderAffectsDishQuantity = doesOrderAffectDishQuantity(status)
    let dishSnapshotId = order.dishSnapshotId
    if (oldDishId !== dishId) {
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
      dishSnapshotId = dishSnapshot.id
    }

    if (oldOrderAffectsDishQuantity && newOrderAffectsDishQuantity) {
      if (oldDishId === dishId) {
        const quantityDiff = quantity - order.quantity
        if (quantityDiff > 0) {
          await decreaseDishQuantity(tx, dishId, quantityDiff)
        } else if (quantityDiff < 0) {
          await increaseDishQuantity(tx, dishId, Math.abs(quantityDiff))
        }
      } else {
        await increaseDishQuantity(tx, oldDishId, order.quantity)
        await decreaseDishQuantity(tx, dishId, quantity)
      }
    } else if (oldOrderAffectsDishQuantity && !newOrderAffectsDishQuantity) {
      await increaseDishQuantity(tx, oldDishId, order.quantity)
    } else if (!oldOrderAffectsDishQuantity && newOrderAffectsDishQuantity) {
      await decreaseDishQuantity(tx, dishId, quantity)
    }

    const newOrder = await tx.order.update({
      where: {
        id: orderId
      },
      data: {
        status,
        dishSnapshotId,
        quantity,
        orderHandlerId
      },
      include: {
        dishSnapshot: true,
        orderHandler: true,
        guest: true
      }
    })

    // Kiểm tra và cập nhật trạng thái bàn sau khi update order
    if (newOrder.tableNumber !== null) {
      // Kiểm tra xem còn đơn hàng active nào khác không
      const activeOrders = await tx.order.findMany({
        where: {
          tableNumber: newOrder.tableNumber,
          status: {
            in: [OrderStatus.Pending, OrderStatus.Processing, OrderStatus.Delivered]
          }
        }
      })

      // Nếu không còn đơn hàng active nào, cập nhật bàn về Available
      if (activeOrders.length === 0) {
        await tx.table.update({
          where: {
            number: newOrder.tableNumber
          },
          data: {
            status: TableStatus.Available
          }
        })
      }
    }

    return newOrder
  })
  const socketRecord = await prisma.socket.findUnique({
    where: {
      guestId: result.guestId!
    }
  })
  return {
    order: result,
    socketId: socketRecord?.socketId
  }
}
